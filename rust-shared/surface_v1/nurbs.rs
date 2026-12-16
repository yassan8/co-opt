//! Tensor-product rational splines. Coordinates and weights remain Euclidean
//! in the document. Only the active (p+1)(q+1) neighbours contribute.
use super::{
    design::*,
    forward::{cross, scale, unit, values, Dual as D, V},
    issue,
    spatial::{Jet2, Scalar},
    Result,
};
use serde_json::{json, Value};
#[derive(Clone)]
pub struct Axis {
    pub degree: usize,
    pub knots: Vec<f64>,
    pub spans: Vec<usize>,
    pub count: usize,
}
impl Axis {
    fn read(v: &Value, name: &str, n: usize) -> Result<Self> {
        let p = integer(v, &format!("degree{name}"), 5)?;
        if p < 1 || n <= p || n > 128 {
            return Err(invalid(format!(
                "Invalid degree or control count for {name}"
            )));
        }
        let k: Vec<f64> = serde_json::from_value(v[name].clone())
            .map_err(|_| invalid(format!("Expected {name} knot vector")))?;
        if k.len() != n + p + 1
            || k.windows(2).any(|a| a[1] < a[0])
            || k.iter().any(|q| !q.is_finite())
            || k[0] != k[p]
            || k[n] != k[n + p]
            || k[p] >= k[p + 1]
            || k[n - 1] >= k[n]
            || !((k[n] - k[p]).is_finite())
        {
            return Err(invalid(format!("Invalid clamped {name} knot vector")));
        }
        if (p + 1..n).any(|i| i + p < n && k[i] == k[i + p]) {
            return Err(invalid(format!(
                "Excessive interior multiplicity for {name}"
            )));
        }
        Ok(Self {
            degree: p,
            spans: (p..n).filter(|&i| k[i] < k[i + 1]).collect(),
            knots: k,
            count: n,
        })
    }
    pub fn min(&self) -> f64 {
        self.knots[self.degree]
    }
    pub fn max(&self) -> f64 {
        self.knots[self.count]
    }
    pub fn breaks(&self) -> impl Iterator<Item = f64> + '_ {
        self.spans.iter().skip(1).map(|i| self.knots[*i])
    }
    pub fn interval(&self, span: usize) -> [f64; 2] {
        [self.knots[span], self.knots[span + 1]]
    }
    pub fn span(&self, t: f64) -> usize {
        let j = self.spans.partition_point(|&i| self.knots[i] <= t);
        self.spans[j.saturating_sub(1)]
    }
    fn basis<T: Scalar>(&self, a: T, s: usize) -> [T; 6] {
        // Grow the locally active triangle using its non-empty span. All
        // denominators straddle that span, including at repeated knots.
        let mut b = [T::zero(); 6];
        b[0] = T::one();
        for k in 1..=self.degree {
            let mut start = T::zero();
            for j in 0..k {
                let l = self.knots[s + 1 + j - k];
                let r = self.knots[s + j + 1];
                let blend = b[j] / T::c(r - l);
                b[j] = start + (T::c(r) - a) * blend;
                start = (a - T::c(l)) * blend;
            }
            b[k] = start;
        }
        b
    }
}
#[derive(Clone)]
pub struct Net {
    pub u: Axis,
    pub v: Axis,
    pub points: Vec<[Key; 4]>,
    pub orientation: f64,
    pub rect: Option<[f64; 4]>,
}
impl Net {
    pub fn read(b: &mut Book, prefix: &str, v: &Value, height: bool) -> Result<Self> {
        if height {
            only(
                v,
                &[
                    "kind", "id", "degreeU", "degreeV", "U", "V", "points", "xmin", "xmax", "ymin",
                    "ymax",
                ],
            )?;
        } else {
            only(
                v,
                &[
                    "kind",
                    "version",
                    "degreeU",
                    "degreeV",
                    "U",
                    "V",
                    "points",
                    "orientation",
                    "unit",
                    "deformations",
                ],
            )?;
            if v.get("unit").is_some_and(|a| a != "mm")
                || v.get("deformations")
                    .is_some_and(|d| !d.as_array().is_some_and(Vec::is_empty))
            {
                return Err(invalid(
                    "XYZ patches require mm and no additional components",
                ));
            }
        }
        let net = v["points"]
            .as_array()
            .filter(|a| !a.is_empty() && a.len() <= 128)
            .ok_or_else(|| invalid("Expected control net [j][i]"))?;
        let nu = net[0].as_array().map_or(0, Vec::len);
        let u = Axis::read(v, "U", nu)?;
        let w = Axis::read(v, "V", net.len())?;
        let rect = if height {
            let bounds = [
                finite(&v["xmin"], "xmin")?,
                finite(&v["xmax"], "xmax")?,
                finite(&v["ymin"], "ymin")?,
                finite(&v["ymax"], "ymax")?,
            ];
            if bounds[0] >= bounds[1] || bounds[2] >= bounds[3] {
                return Err(invalid("Invalid NURBS height rectangle"));
            }
            Some(bounds)
        } else {
            None
        };
        let orientation = if height {
            1.
        } else {
            finite(&v["orientation"], "orientation")?
        };
        if orientation.abs() != 1. {
            return Err(invalid("Orientation must be +1 or -1"));
        }
        let mut points = Vec::with_capacity(nu * net.len());
        for (j, row) in net.iter().enumerate() {
            let row = row
                .as_array()
                .filter(|a| a.len() == nu)
                .ok_or_else(|| invalid("Ragged NURBS net"))?;
            for (i, p) in row.iter().enumerate() {
                let id = format!("{prefix}.{i}.{j}");
                let mut keys = [0; 4];
                let weight = if height {
                    let [h, w] = fixed(p, "[H,w]")?;
                    keys[2] = b.add(format!("{id}.h"), h, "mm")?;
                    w
                } else {
                    let a: [f64; 4] = fixed(p, "[X,Y,Z,w]")?;
                    for (k, c) in ["x", "y", "z"].iter().enumerate() {
                        keys[k] = b.add(format!("{id}.{c}"), a[k], "mm")?
                    }
                    a[3]
                };
                if weight <= 0. {
                    return Err(invalid("NURBS weights must be positive").at("control", id));
                }
                keys[3] = b.add(format!("{id}.logW"), weight.ln(), "1")?;
                if i == 0 && j == 0 {
                    b.vars[keys[3]].fixed = true
                }
                points.push(keys);
            }
        }
        Ok(Self {
            u,
            v: w,
            points,
            orientation,
            rect,
        })
    }
    pub fn cell<T: Scalar>(
        &self,
        u: T,
        v: T,
        i: usize,
        j: usize,
        get: impl Fn(Key) -> T,
    ) -> Result<[T; 3]> {
        let bu = self.u.basis(u, i);
        let bv = self.v.basis(v, j);
        let start = (j - self.v.degree) * self.u.count + i - self.u.degree;
        let mut top = f64::NEG_INFINITY;
        for l in 0..=self.v.degree {
            for k in 0..=self.u.degree {
                top = top.max(get(self.points[start + k + l * self.u.count][3]).bounds().1);
            }
        }
        let mut den = T::zero();
        let mut xyz = [T::zero(); 3];
        for l in 0..=self.v.degree {
            for k in 0..=self.u.degree {
                let cp = self.points[start + k + l * self.u.count];
                let a = bu[k] * bv[l] * (get(cp[3]) - T::c(top)).exp();
                den = den + a;
                for coord in if self.rect.is_some() { 2..3 } else { 0..3 } {
                    xyz[coord] = xyz[coord] + a * get(cp[coord])
                }
            }
        }
        if den.bounds().1 <= 0. {
            return Err(invalid("Singular rational weight denominator"));
        }
        Ok(xyz.map(|a| a / den))
    }
    pub fn eval<T: Scalar>(&self, u: T, v: T, get: impl Fn(Key) -> T + Copy) -> Result<[T; 3]> {
        let u = u.restrict(self.u.min(), self.u.max())?;
        let v = v.restrict(self.v.min(), self.v.max())?;
        let mut result: Option<[T; 3]> = None;
        // Check both sides of a knot. A valid point may have a one-sided
        // gradient or Hessian. Enclose all intersected spans on a ray segment.
        let (a, b) = u.bounds();
        let (c, d) = v.bounds();
        let range = |ax: &Axis, lo: f64, hi: f64| {
            let i = ax.spans.partition_point(|&s| ax.knots[s + 1] < lo);
            let j = ax.spans.partition_point(|&s| ax.knots[s] <= hi);
            i..j
        };
        for t in range(&self.v, c, d) {
            for s in range(&self.u, a, b) {
                let (i, j) = (self.u.spans[s], self.v.spans[t]);
                let r = self.cell(
                    u.restrict(self.u.knots[i], self.u.knots[i + 1])?,
                    v.restrict(self.v.knots[j], self.v.knots[j + 1])?,
                    i,
                    j,
                    get,
                )?;
                result = Some(match result {
                    None => r,
                    Some(prev) => std::array::from_fn(|k| prev[k].join(r[k])),
                })
            }
        }
        result.ok_or_else(|| issue("OUTSIDE_DOMAIN", "No active spline interval"))
    }
    /// Global absolute slope bounds in physical x and y for a positive-weight
    /// height net. At a point of height H, dH = d(sum B*w*(h-H))/sum B*w
    /// with the H in the numerator held fixed. Each homogeneous difference
    /// is bounded by 2*max(w)*(max(h)-min(h)). The derivative basis is a
    /// partition of unity on every positive span, also at one-sided limits.
    pub(super) fn slope_bounds<const N: usize>(&self, values: &[D<N>]) -> Option<[f64; 2]> {
        let [a, b, c, d] = self.rect?;
        let mut h = [f64::INFINITY, f64::NEG_INFINITY];
        let mut log_w = h;
        for p in &self.points {
            let (v, w) = (values[p[2]].x, values[p[3]].x);
            if !v.is_finite() || !w.is_finite() {
                return None;
            }
            h = [h[0].min(v), h[1].max(v)];
            log_w = [log_w[0].min(w), log_w[1].max(w)];
        }
        let scale = 2. * (h[1] - h[0]) * (log_w[1] - log_w[0]).exp();
        let bound = |axis: &Axis, width: f64| {
            let span = axis
                .spans
                .iter()
                .map(|&i| axis.knots[i + 1] - axis.knots[i])
                .fold(f64::INFINITY, f64::min);
            scale * axis.degree as f64 / span * ((axis.max() - axis.min()) / width)
        };
        let limits = [bound(&self.u, b - a), bound(&self.v, d - c)];
        limits.iter().all(|n| n.is_finite()).then_some(limits)
    }

    pub fn height<T: Scalar>(&self, x: T, y: T, get: impl Fn(Key) -> T + Copy) -> Result<T> {
        let [a, b, c, d] = self.rect.ok_or_else(|| invalid("Expected a height net"))?;
        let map = |x: T, l: f64, h: f64, axis: &Axis| -> Result<T> {
            let x = x.restrict(l, h)?;
            Ok(T::c(axis.min()) + (x - T::c(l)) * T::c((axis.max() - axis.min()) / (h - l)))
        };
        Ok(self.eval(map(x, a, b, &self.u)?, map(y, c, d, &self.v)?, get)?[2])
    }
    pub fn spatial<const N: usize>(&self, u: D<N>, v: D<N>, p: &[D<N>]) -> Result<[Jet2<N>; 3]> {
        self.eval(Jet2::x(u), Jet2::y(v), |k| Jet2::constant(p[k]))
    }
    pub fn normal<const N: usize>(&self, s: &[Jet2<N>; 3]) -> Result<V<N>> {
        unit(scale(
            cross(s.map(|q| q.x), s.map(|q| q.y)),
            D::constant(self.orientation),
        ))
    }
}
pub struct UV<'a> {
    pub patch: &'a Net,
    pub uv: [f64; 2],
    pub order: usize,
}
impl Problem for UV<'_> {
    fn run<const N: usize>(&self, x: &[D<N>], _: &mut Tape) -> Result<Output<N>> {
        let s = self
            .patch
            .spatial(D::constant(self.uv[0]), D::constant(self.uv[1]), x)?;
        let first = s.iter().all(|q| q.grad_ok());
        let second = s.iter().all(|q| q.hess_ok());
        let mut o = Output::new(json!({"uv":self.uv,"validity":[true,first,second]}));
        o.vector("S", s.map(|q| q.v), "mm");
        if self.order > 0 {
            o.vector("Su", s.map(|q| q.x), "mm");
            o.vector("Sv", s.map(|q| q.y), "mm");
            if let Ok(n) = self.patch.normal(&s) {
                o.vector("normal", n, "1");
                o.meta["normal"] = json!(values(n))
            } else {
                o.diagnostics
                    .push(issue("SINGULAR_DERIVATIVE", "No unique patch normal"))
            }
        }
        if self.order > 1 {
            o.vector("Suu", s.map(|q| q.xx), "mm");
            o.vector("Suv", s.map(|q| q.xy), "mm");
            o.vector("Svv", s.map(|q| q.yy), "mm");
        }
        if !second {
            let e = issue("NONSMOOTH", "Spline knot derivatives disagree");
            for row in &mut o.rows {
                if !row.v.x.is_finite() {
                    row.invalid = Some(e.clone())
                }
            }
            o.diagnostics.push(e);
        }
        Ok(o)
    }
}
#[cfg(test)]
pub(super) mod tests {
    use super::super::shape::tests::{call, check_gradients, close, graph, metric};
    use super::*;
    pub fn n1() -> Value {
        let n = &super::super::tests::cases()["nurbs"];
        json!({"version":1,"op":"evalUV","surfaceId":"F","uv":n["uv"],"shape":{"version":1,"kind":"nurbsPatch","orientation":1,
            "U":n["U"],"V":n["V"],"degreeU":1,"degreeV":1,"points":n["points"]}})
    }
    #[test]
    fn n1_fixed_parameter_and_log_weight() {
        let n = &super::super::tests::cases()["nurbs"];
        let mut v = n1();
        check_gradients(
            &mut v,
            vec!["F.patch.1.1.logW".into(), "F.patch.1.1.z".into()],
            vec![1., 1.],
            &[
                "S.z", "Su.z", "Sv.z", "normal.x", "normal.y", "normal.z", "Suv.x", "Suu.y",
            ],
        );
        let a = call(&v);
        for (i, k) in ["x", "y", "z"].iter().enumerate() {
            for id in ["S", "Su", "Sv", "normal"] {
                close(
                    &metric(&a, &format!("{id}.{k}"))["value"],
                    n[id][i].as_f64().unwrap(),
                    1e-12,
                )
            }
            close(
                &metric(&a, &format!("S.{k}"))["derivatives"][0],
                n["dS_dLogW11_fixedUV"][i].as_f64().unwrap(),
                1e-12,
            )
        }
        for row in v["shape"]["points"].as_array_mut().unwrap() {
            for cp in row.as_array_mut().unwrap() {
                cp[3] = json!(cp[3].as_f64().unwrap() * 1e120)
            }
        }
        close(&metric(&call(&v), "S.z")["value"], 0.4, 1e-13);
        let mut v = n1();
        v["shape"]["points"][0][0][3] = json!(-1.);
        assert_eq!(super::super::execute(&v)["error"]["code"], "INVALID_SHAPE");
        let mut v = n1();
        v["shape"]["U"] = json!([0, 1, 1]);
        assert_eq!(super::super::execute(&v)["error"]["code"], "INVALID_SHAPE");
    }
    #[test]
    fn rational_arc_and_endpoints() {
        let mut v = n1();
        let w = std::f64::consts::FRAC_1_SQRT_2;
        v["shape"]["points"] = json!([
            [[1, 0, 0, 1], [1, 1, 0, w], [0, 1, 0, 1]],
            [[1, 0, 1, 1], [1, 1, 1, w], [0, 1, 1, 1]]
        ]);
        v["shape"]["U"] = json!([0, 0, 0, 1, 1, 1]);
        v["shape"]["degreeU"] = json!(2);
        let a = call(&v);
        for axis in ["x", "y"] {
            for k in ["S", "normal"] {
                close(&metric(&a, &format!("{k}.{axis}"))["value"], w, 1e-12)
            }
        }
        close(&metric(&a, "S.z")["value"], 0.5, 1e-13);
        v["uv"] = json!([1, 1]);
        let a = call(&v);
        close(&metric(&a, "S.y")["value"], 1., 1e-13);
        close(&metric(&a, "Su.x")["value"], -2. * w, 1e-13);
    }
    #[test]
    fn local_height_nonuniform_support_and_breaks() {
        let mut d = json!({"kind":"nurbsHeight","id":"h","xmin":-2,"xmax":2,"ymin":-1,"ymax":1,"U":[0,0,0,0.3,0.3,1,1,1],"V":[0,0,1,1],"degreeU":2,"degreeV":1,
                "points":vec![vec![[0.,1.];5];2]});
        let mut v = graph(json!({"kind":"plane"}), json!([d]), -2., 1.);
        close(&metric(&call(&v), "z")["value"], 0., 1e-12);
        for row in d["points"].as_array_mut().unwrap() {
            for p in row.as_array_mut().unwrap() {
                p[0] = json!(0.5)
            }
        }
        v["shape"]["deformations"] = json!([d]);
        v["x"] = json!(-0.8);
        let a = call(&v);
        assert_eq!(a["validity"], json!([true, true, true]));
        close(&metric(&a, "z")["value"], 0.5, 1e-12);
        v["shape"]["deformations"][0]["points"][0][3][0] = json!(4.);
        v["y"] = json!(0.);
        assert_eq!(call(&v)["validity"], json!([true, false, false]));
        v["x"] = json!(-1.);
        v["gradient"] = json!({"mode":"adRequired","variables":["S07.h.nurbsHeight.3.0.h"]});
        close(&metric(&call(&v), "z")["derivatives"][0], 0., 1e-13);
        v["x"] = json!(0.1);
        check_gradients(
            &mut v,
            vec![
                "S07.h.nurbsHeight.3.0.h".into(),
                "S07.h.nurbsHeight.3.0.logW".into(),
            ],
            vec![1., 1.],
            &["z", "zx", "zy", "zxx", "zxy"],
        );
        v["x"] = json!(3.);
        assert_eq!(super::super::execute(&v)["error"]["code"], "OUTSIDE_DOMAIN")
    }
}
