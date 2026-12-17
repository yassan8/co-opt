//! Compilation validates and resolves stable component/term IDs once. Units are
//! mm, inverse mm, radians and the specified dimensionless normalizations.
use super::{
    design::*,
    forward::{unit, values, Dual as D},
    issue,
    spatial::{Jet2, Scalar},
    version, Result,
};
use serde_json::{json, Value};
use std::collections::BTreeSet;
#[derive(Clone)]
pub enum Base {
    MultiZone(super::zones::Profile),
    Patch(super::nurbs::Net),
    Plane,
    LegacyToric {
        cx: Key,
        cy: Key,
        k: Key,
        axis: f64,
    },
    Toroidal {
        a: Key,
        b: Key,
        k: Key,
        terms: Vec<(usize, Key)>,
    },
    Conic {
        c: Key,
        k: Key,
    },
    Biconic {
        cx: Key,
        cy: Key,
        kx: Key,
        ky: Key,
    },
}
#[derive(Clone)]
pub enum Component {
    Height(super::nurbs::Net),
    Basis(super::basis::Basis),
    // Constructed internally by shadow::reference, never accepted in a model.
    StopBasis(super::basis::Basis),
    Radial(Vec<(usize, Key)>),
    XY {
        lx: Key,
        ly: Key,
        terms: Vec<(usize, usize, Key)>,
    },
}
#[derive(Clone)]
pub struct Shape {
    pub id: String,
    pub base: Base,
    pub comps: Vec<Component>,
}
pub(super) fn terms(v: &Value) -> Result<&Vec<Value>> {
    v["terms"]
        .as_array()
        .filter(|a| a.len() <= 4096)
        .ok_or_else(|| invalid("terms array required, maximum 4096 entries"))
}
pub(super) fn coeff(b: &mut Book, id: String, t: &Value, unit: &str) -> Result<Key> {
    if t.get("unit").is_some_and(|x| x != unit) {
        return Err(invalid(format!("Expected {unit} for {id}")));
    }
    b.add(id, finite(&t["a"], "a")?, unit)
}
pub(super) fn length(b: &mut Book, p: &str, v: &Value, k: &str) -> Result<Key> {
    let a = finite(&v[k], k)?;
    if a <= 0. {
        return Err(invalid(format!("{k} must be positive")));
    }
    b.add(format!("{p}.{k}"), a, "mm")
}
fn parameter(b: &mut Book, id: &str, v: &Value, k: &str, unit: &str) -> Result<Key> {
    b.add(format!("{id}.base.{k}"), finite(&v[k], k)?, unit)
}
impl Shape {
    pub fn compile(row: &Value, b: &mut Book) -> Result<Self> {
        let sid = ident(row, "surfaceId")?;
        Self::load(&row["shape"], sid, b).map_err(|e| e.at("surfaceId", sid))
    }
    pub fn load(v: &Value, id: &str, b: &mut Book) -> Result<Self> {
        version(v, "shape", "UNSUPPORTED_SHAPE_VERSION")?;
        if v["kind"] == "nurbsPatch" {
            return Ok(Self {
                id: id.into(),
                base: Base::Patch(super::nurbs::Net::read(
                    b,
                    &format!("{id}.patch"),
                    v,
                    false,
                )?),
                comps: vec![],
            });
        }
        only(v, &["version", "kind", "base", "deformations", "unit"])?;
        if v["kind"] != "graph" || v.get("unit").is_some_and(|u| u != "mm") {
            return Err(invalid("Expected a graph surface in mm"));
        }
        let a = &v["base"];
        let base = match ident(a, "kind")? {
            "plane" => {
                only(a, &["kind"])?;
                Base::Plane
            }
            "conic" => {
                only(a, &["kind", "c", "k"])?;
                Base::Conic {
                    c: parameter(b, id, a, "c", "1/mm")?,
                    k: parameter(b, id, a, "k", "1")?,
                }
            }
            "multiZone" => Base::MultiZone(super::zones::Profile::read(b, id, a)?),
            "biconic" => {
                only(a, &["kind", "cx", "cy", "kx", "ky"])?;
                Base::Biconic {
                    cx: parameter(b, id, a, "cx", "1/mm")?,
                    cy: parameter(b, id, a, "cy", "1/mm")?,
                    kx: parameter(b, id, a, "kx", "1")?,
                    ky: parameter(b, id, a, "ky", "1")?,
                }
            }

            "legacyToric" => {
                only(a, &["kind", "cx", "cy", "k", "axisDeg"])?;
                Base::LegacyToric {
                    cx: parameter(b, id, a, "cx", "1/mm")?,
                    cy: parameter(b, id, a, "cy", "1/mm")?,
                    k: parameter(b, id, a, "k", "1")?,
                    axis: number(a, "axisDeg", 0.)?.to_radians(),
                }
            }
            "toroidalY" => {
                only(a, &["kind", "a", "b", "k", "terms"])?;
                let mut profile = vec![];
                if a.get("terms").is_some() {
                    for t in terms(a)? {
                        only(t, &["p", "a", "unit"])?;
                        let p = integer(t, "p", 16)?;
                        if p < 2 || p % 2 != 0 {
                            return Err(invalid("Toroidal profile uses even powers from 2 to 16"));
                        }
                        profile.push((
                            p,
                            coeff(
                                b,
                                format!("{id}.base.profile.{p}"),
                                t,
                                &format!("mm^{}", 1 - p as i32),
                            )?,
                        ));
                    }
                }
                Base::Toroidal {
                    a: parameter(b, id, a, "a", "1/mm")?,
                    b: parameter(b, id, a, "b", "1/mm")?,
                    k: parameter(b, id, a, "k", "1")?,
                    terms: profile,
                }
            }
            _ => return Err(invalid("Unknown base surface")),
        };
        let mut q = false;
        let mut comps = Vec::new();
        let mut ids = BTreeSet::new();
        let ds = match v.get("deformations") {
            None => &[][..],
            Some(q) => q
                .as_array()
                .filter(|v| v.len() <= 128)
                .ok_or_else(|| invalid("Invalid deformation list"))?
                .as_slice(),
        };
        for d in ds {
            let name = ident(d, "id")?;
            let kind = ident(d, "kind")?;
            if name == "base" || name == "patch" || !ids.insert(name) {
                return Err(invalid("Duplicate or reserved component ID"));
            }
            let prefix = format!("{id}.{name}.{kind}");
            comps.push(match kind {
                "radial" => {
                    only(d, &["id", "kind", "terms"])?;
                    let mut c = vec![];
                    for t in terms(d)? {
                        only(t, &["p", "a", "unit"])?;
                        let p = integer(t, "p", 30)?;
                        if p < 2 {
                            return Err(invalid("Radial exponent must be >= 2"));
                        }
                        if p == 2 {
                            b.warnings
                                .push(format!("{prefix}.2 overlaps vertex curvature"))
                        }
                        c.push((
                            p,
                            coeff(
                                b,
                                format!("{prefix}.{p}"),
                                t,
                                &format!("mm^{}", 1 - p as i32),
                            )?,
                        ));
                    }
                    Component::Radial(c)
                }
                "xy" => {
                    only(d, &["id", "kind", "Lx", "Ly", "terms", "symmetricX"])?;
                    let lx = length(b, &prefix, d, "Lx")?;
                    let ly = length(b, &prefix, d, "Ly")?;
                    let sym = match d.get("symmetricX") {
                        None => false,
                        Some(v) => v
                            .as_bool()
                            .ok_or_else(|| invalid("Expected boolean symmetricX"))?,
                    };
                    let mut c = vec![];
                    for t in terms(d)? {
                        only(t, &["i", "j", "a", "unit"])?;
                        let i = integer(t, "i", 10)?;
                        let j = integer(t, "j", 10)?;
                        if i + j > 10 {
                            return Err(invalid("XY total order exceeds 10"));
                        }
                        let k = coeff(b, format!("{prefix}.{i}.{j}"), t, "mm")?;
                        if sym && i % 2 == 1 {
                            if b.vars[k].value != 0. {
                                return Err(invalid("Odd X terms must vanish for symmetricX"));
                            }
                            b.vars[k].fixed = true;
                        }
                        if i + j <= 2 {
                            b.warnings.push(format!(
                                "{prefix}.{i}.{j} may duplicate {}",
                                ["axial position", "tilt", "curvature"][i + j]
                            ))
                        }
                        c.push((i, j, k))
                    }
                    Component::XY { lx, ly, terms: c }
                }

                "chebyshev" | "zernikeRMS" | "qcon" | "qbfs" | "q2d" => {
                    if kind.starts_with('q') {
                        if q {
                            return Err(invalid("Only one Q component is supported per surface"));
                        }
                        q = true
                    }
                    Component::Basis(super::basis::Basis::read(b, &prefix, kind, d, &base)?)
                }
                "nurbsHeight" => Component::Height(super::nurbs::Net::read(b, &prefix, d, true)?),
                _ => return Err(invalid(format!("Unknown deformation {kind}"))),
            })
        }
        Ok(Self {
            id: id.to_string(),
            base,
            comps,
        })
    }
    pub fn eval<T: Scalar>(&self, x: T, y: T, get: impl Fn(Key) -> T + Copy) -> Result<T> {
        let r2 = x.sq() + y.sq();
        let o = T::one();
        let mut z = match self.base {
            Base::Patch(_) => return Err(invalid("XYZ height needs inverse projection")),
            Base::Plane => T::zero(),
            Base::MultiZone(ref profile) => profile.sag(r2, get)?,
            Base::LegacyToric { cx, cy, k, axis } => {
                // The original row stores a sum of two meridional sections.
                let (sn, cs) = axis.sin_cos();
                let sx = (x * T::c(cs) + y * T::c(sn)).sq();
                let sy = (y * T::c(cs) - x * T::c(sn)).sq();
                get(cx) * sx / (o + (o - (o + get(k)) * get(cx).sq() * sx).sqrt()?)
                    + get(cy) * sy / (o + (o - (o + get(k)) * get(cy).sq() * sy).sqrt()?)
            }
            Base::Toroidal { a, b, k, ref terms } => {
                let mut h =
                    get(b) * y.sq() / (o + (o - (o + get(k)) * get(b).sq() * y.sq()).sqrt()?);
                for &(p, key) in terms {
                    h = h + get(key) * y.pow(p)
                }
                let v = o - get(a) * h;
                if v.bounds().1 <= 0. {
                    return Err(issue("OUTSIDE_DOMAIN", "Toroidal vertex branch has ended"));
                }
                let v = v.restrict(f64::MIN_POSITIVE, f64::INFINITY)?;
                h + get(a) * x.sq() / (v + (v.sq() - get(a).sq() * x.sq()).sqrt()?)
            }
            Base::Conic { c, k } => {
                get(c) * r2 / (o + (o - (o + get(k)) * get(c).sq() * r2).sqrt()?)
            }
            Base::Biconic { cx, cy, kx, ky } => {
                let h = o
                    - (o + get(kx)) * get(cx).sq() * x.sq()
                    - (o + get(ky)) * get(cy).sq() * y.sq();
                (get(cx) * x.sq() + get(cy) * y.sq()) / (o + h.sqrt()?)
            }
        };
        for comp in &self.comps {
            match comp {
                Component::Height(t) => z = z + t.height(x, y, get)?,
                Component::Basis(t) => z = z + t.eval(x, y, get)?,
                Component::StopBasis(t) => z = z + t.stop_equation(x, y, get)?,
                Component::Radial(terms) => {
                    for &(p, a) in terms {
                        if p % 2 == 0 {
                            z = z + get(a) * r2.pow(p / 2)
                        } else if r2.bounds().1 > 0. {
                            z = z + get(a) * r2.pow(p / 2) * r2.sqrt()?
                        }
                    }
                }
                Component::XY { lx, ly, terms } => {
                    if get(*lx).bounds().0 <= 0. || get(*ly).bounds().0 <= 0. {
                        return Err(invalid("Nonpositive XY scale"));
                    }
                    let u = x / get(*lx);
                    let v = y / get(*ly);
                    for &(i, j, a) in terms {
                        z = z + get(a) * u.pow(i) * v.pow(j)
                    }
                }
            }
        }
        Ok(z)
    }
    pub fn spatial<const N: usize>(&self, x: D<N>, y: D<N>, vars: &[D<N>]) -> Result<Jet2<N>> {
        if let Base::Patch(n) = &self.base {
            return n.project(x, y, vars);
        }
        let f = self
            .eval(Jet2::x(x), Jet2::y(y), |i| Jet2::constant(vars[i]))
            .map_err(|e| e.at("surfaceId", self.id.as_str()))?;
        if !f.v.x.is_finite() {
            return Err(issue("OUTSIDE_DOMAIN", "Nonfinite surface value")
                .at("surfaceId", self.id.as_str()));
        }
        Ok(f)
    }
}
pub struct Sample<'a> {
    pub shape: &'a Shape,
    pub xy: [f64; 2],
    pub order: usize,
}
impl Problem for Sample<'_> {
    fn run<const N: usize>(&self, x: &[D<N>], _: &mut Tape) -> Result<Output<N>> {
        let (f, sign) = super::geometry::Chart::new(self.shape, x)?
            .point(self.xy, x)
            .map_err(|e| e.at("surfaceId", self.shape.id.as_str()))?;
        let mut out = Output::new(json!({"surfaceId":self.shape.id,"xyMm":self.xy,
            "validity":[true,f.grad_ok(),f.hess_ok()]}));
        out.add("z", f.v, "mm");
        if self.order > 0 {
            out.add("zx", f.x, "1");
            out.add("zy", f.y, "1");
            if f.grad_ok() {
                let n = unit([-f.x, -f.y, D::constant(1.)])?.map(|a| a * sign);
                out.vector("normal", n, "1");
                out.meta["normal"] = json!(values(n))
            }
        }
        if self.order > 1 {
            out.add("zxx", f.xx, "1/mm");
            out.add("zxy", f.xy, "1/mm");
            out.add("zyy", f.yy, "1/mm");
        }
        if !f.grad_ok() {
            out.invalidate(
                issue(
                    "SINGULAR_DERIVATIVE",
                    "A finite sag has no regular gradient here",
                )
                .at("surfaceId", self.shape.id.as_str()),
            );
        }
        Ok(out)
    }
}
pub fn api(v: &Value) -> Result<Value> {
    let mut b = Book::default();
    let s = Shape::compile(v, &mut b)?;
    if v["op"] == "compileShape" {
        let mut domains = vec![];
        if let Base::Patch(p) = &s.base {
            domains.push(json!({"chart":"uv","u":[p.u.min(),p.u.max()],"v":[p.v.min(),p.v.max()],"projection":"uniqueRegularOnly"}))
        } else {
            domains.push(json!({"chart":"xyMm","branch":"vertex","requiresRealRadicands":true}))
        }
        if let Base::MultiZone(p) = &s.base {
            domains.push(json!({"innerMm":p.0.iter().map(|z|z.inner).collect::<Vec<_>>(), "continuity":"C0", "boundary":"outerZone"}));
        }
        for d in &s.comps {
            use super::basis::Basis;
            match d {
                Component::Height(p) => domains.push(json!({"rectangleMm":p.rect})),
                Component::Basis(Basis::Rectangle(i, j, _)) => {
                    domains.push(json!({"halfWidthsMm":[b.vars[*i].value,b.vars[*j].value]}))
                }
                Component::Basis(
                    Basis::Qcon(i, _) | Basis::Forbes(i, _, _) | Basis::Zernike(i, _),
                ) => domains.push(json!({"diskRadiusMm":b.vars[*i].value})),
                _ => (),
            }
        }
        return Ok(
            json!({"domains":domains,"shape":v["shape"],"surfaceId":s.id,"parameters":b.vars,"warnings":b.warnings,
            "capabilities":if matches!(s.base,Base::Patch(_)){vec!["evalUV","evalXY","intersect","traceWithJacobian","localGeometry","manufacturing","thickness","optimize"]}else{vec!["evalXY","intersect","traceWithJacobian","localGeometry","manufacturing","thickness","optimize"]}}),
        );
    }
    let order = if v.get("order").is_some() {
        integer(v, "order", 2)?
    } else {
        2
    };
    if v["op"] == "evalUV" {
        let Base::Patch(patch) = &s.base else {
            return Err(invalid("evalUV requires an XYZ patch"));
        };
        return solve(
            &b,
            &super::nurbs::UV {
                patch,
                uv: fixed(&v["uv"], "uv")?,
                order,
            },
            v,
        );
    }
    solve(
        &b,
        &Sample {
            shape: &s,
            xy: [finite(&v["x"], "x")?, finite(&v["y"], "y")?],
            order,
        },
        v,
    )
}
#[cfg(test)]
pub(super) mod tests {
    use super::*;
    pub fn call(v: &Value) -> Value {
        let a = super::super::execute(v);
        assert_eq!(a["ok"], true, "{v} -> {a}");
        a["result"].clone()
    }
    pub fn metric<'a>(a: &'a Value, id: &str) -> &'a Value {
        a["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["id"] == id)
            .unwrap_or_else(|| panic!("{id} missing in {a}"))
    }
    pub fn close(v: &Value, e: f64, tol: f64) {
        assert!((v.as_f64().unwrap() - e).abs() <= tol, "{v} vs {e}")
    }
    pub fn graph(base: Value, ds: Value, x: f64, y: f64) -> Value {
        json!({"version":1,"op":"evalXY","surfaceId":"S07","x":x,"y":y,"shape":{"kind":"graph","version":1,"base":base,"deformations":ds}})
    }
    pub fn compare(a: &Value, z: &Value, x: &Value, y: &Value) {
        for (k, w) in [("z", z), ("zx", x), ("zy", y)] {
            if let Some(e) = w.as_f64() {
                close(&metric(a, k)["value"], e, 1e-11)
            }
        }
    }
    pub fn check_gradients(v: &mut Value, names: Vec<String>, scales: Vec<f64>, rows: &[&str]) {
        v["gradient"] = json!({"mode":"adRequired","variables":names});
        let a = call(v);
        let mut pass = vec![0; rows.len() * names.len()];
        for step in [1e-3, 1e-4, 1e-5, 1e-6] {
            v["gradient"] = json!({"mode":"finiteDifferenceCheck","variables":names,"step":step,"scales":scales});
            let b = call(v);
            for (i, &k) in rows.iter().enumerate() {
                for (j, name) in names.iter().enumerate() {
                    let f = metric(&a, k)["derivatives"][j].as_f64().unwrap() * scales[j];
                    let g = metric(&b, k)["derivatives"][j].as_f64().unwrap() * scales[j];
                    if (f - g).abs() <= 1e-8 + 1e-5 * f.abs().max(g.abs()) {
                        pass[i * names.len() + j] += 1
                    } else if step == 1e-6 && pass[i * names.len() + j] < 2 {
                        panic!("{k} {name}: AD {f}, FD {g}, counts {pass:?}")
                    }
                }
            }
        }
        assert!(pass.iter().all(|n| *n >= 2));
        v["gradient"] = json!({"mode":"adRequired","variables":names});
    }
    #[test]
    fn b1_b4_p1_p4() {
        let g = super::super::tests::cases();
        let c = &g["sagXY"];
        for row in c["rows"].as_array().unwrap() {
            let id = row[0].as_str().unwrap();
            let a = &c["bases"][row[1].as_str().unwrap()];
            let mut ds = json!([]);
            if id.starts_with('P') {
                let t = c["termsForPOnly"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|t| json!({"i":t[0],"j":t[1],"a":t[2]}))
                    .collect::<Vec<_>>();
                ds = json!([{"id":"d1","kind":"xy","Lx":10.,"Ly":8.,"terms":t}])
            }
            let mut v = graph(
                json!({"kind":"biconic","cx":a[0],"cy":a[1],"kx":a[2],"ky":a[3]}),
                ds,
                row[2].as_f64().unwrap(),
                row[3].as_f64().unwrap(),
            );
            let out = call(&v);
            compare(&out, &row[4], &row[5], &row[6]);
            if id == "B2" {
                v["shape"]["base"] = json!({"kind":"conic","c":0.01,"k":0});
                compare(&call(&v), &row[4], &row[5], &row[6]);
            }
            if id == "P3" {
                let names = [
                    "base.cx",
                    "base.cy",
                    "base.kx",
                    "base.ky",
                    "d1.xy.2.1",
                    "d1.xy.1.2",
                    "d1.xy.Lx",
                    "d1.xy.Ly",
                ]
                .map(|k| format!("S07.{k}"))
                .to_vec();
                check_gradients(
                    &mut v,
                    names,
                    vec![0.01, 0.01, 1., 1., 1., 1., 10., 8.],
                    &["z", "zx", "zy", "zxy", "normal.x", "normal.y", "normal.z"],
                );
                let a = call(&v);
                v["shape"]["deformations"][0]["terms"]
                    .as_array_mut()
                    .unwrap()
                    .reverse();
                let b = call(&v);
                for k in ["z", "zx", "zy"] {
                    for j in 0..8 {
                        close(
                            &metric(&a, k)["derivatives"][j],
                            metric(&b, k)["derivatives"][j].as_f64().unwrap(),
                            1e-13,
                        )
                    }
                }
            }
        }
    }
    #[test]
    fn r1_origin_negative_domain_and_bad_input() {
        let r = &super::super::tests::cases()["families"][1];
        let ts = r["terms"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| json!({"p":t[0],"a":t[1]}))
            .collect::<Vec<_>>();
        let mut v = graph(
            json!({"kind":"plane"}),
            json!([{"kind":"radial","id":"r","terms":ts}]),
            3.,
            4.,
        );
        compare(&call(&v), &r["z"], &r["zx"], &r["zy"]);
        v["x"] = json!(0.);
        v["y"] = json!(0.);
        let a = call(&v);
        for k in ["zxx", "zyy"] {
            close(&metric(&a, k)["value"], 0.004, 1e-14)
        }
        v["shape"]["deformations"][0]["terms"][1]["p"] = json!(2);
        assert_eq!(api(&v).unwrap_err().code, "INVALID_SHAPE");
        v["shape"]["deformations"] = json!([]);
        v["shape"]["base"] = json!({"kind":"conic","c":1.,"k":0.});
        v["x"] = json!(1.);
        let edge = call(&v);
        assert_eq!(edge["validity"], json!([true, false, false]));
        assert_eq!(metric(&edge, "z")["value"], 1.);
        v["x"] = json!(2.);
        assert_eq!(api(&v).unwrap_err().code, "OUTSIDE_DOMAIN");
        v["shape"]["version"] = json!(9);
        assert_eq!(api(&v).unwrap_err().code, "UNSUPPORTED_SHAPE_VERSION");
    }
}
