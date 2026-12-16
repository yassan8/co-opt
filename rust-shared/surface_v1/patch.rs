//! Inverse projection and first hit of a rational patch. The distance and
//! the two spline coordinates are independent unknowns in one local solve.
use super::{
    bezier::{dot, length, minus, plus, times, Cell, C},
    design::*,
    forward::{values, Dual as D},
    intersect::{Event, Range, Ray},
    issue,
    nurbs::Net,
    spatial::Jet2,
    Result,
};
use std::borrow::Cow;

struct Inverse {
    rows: [C; 3],
    rcond: f64,
}
impl Inverse {
    fn new(cols: [C; 3]) -> Option<Self> {
        let scales = cols.map(length);
        if scales.iter().any(|s| !s.is_finite() || *s <= 1e-30) {
            return None;
        }
        let mut a = [[0.; 6]; 3];
        let mut norm = 0_f64;
        for i in 0..3 {
            for j in 0..3 {
                a[i][j] = cols[j][i] / scales[j]
            }
            norm = norm.max(a[i][..3].iter().map(|x| x.abs()).sum());
            a[i][i + 3] = 1.;
        }
        for k in 0..3 {
            let pick = (k..3)
                .max_by(|&i, &j| a[i][k].abs().total_cmp(&a[j][k].abs()))
                .unwrap();
            a.swap(k, pick);
            let pivot = a[k][k];
            if pivot.abs() < 1e-15 {
                return None;
            }
            for j in 0..6 {
                a[k][j] /= pivot
            }
            for i in 0..3 {
                if i != k {
                    let f = a[i][k];
                    for j in 0..6 {
                        a[i][j] -= f * a[k][j]
                    }
                }
            }
        }
        let mut inv = 0_f64;
        let rows = std::array::from_fn(|i| {
            inv = inv.max(a[i][3..].iter().map(|x| x.abs()).sum());
            std::array::from_fn(|j| a[i][j + 3] / scales[i])
        });
        Some(Self {
            rows,
            rcond: 1. / (norm * inv),
        })
    }
    fn solve(&self, y: C) -> C {
        self.rows.map(|a| dot(a, y))
    }
}
#[derive(Clone, Copy)]
struct Root {
    u: f64,
    v: f64,
    t: f64,
    it: usize,
}
impl Root {
    fn stored(self) -> [f64; 4] {
        [self.t, self.u, self.v, self.it as f64]
    }
    fn from(a: [f64; 4]) -> Self {
        Self {
            t: a[0],
            u: a[1],
            v: a[2],
            it: a[3] as usize,
        }
    }
}
fn endpoints(t: f64, a: [f64; 2]) -> f64 {
    let tol = 64. * f64::EPSILON * (1. + t.abs() + a[0].abs() + a[1].abs());
    if (t - a[0]).abs() <= tol {
        a[0]
    } else if (t - a[1]).abs() <= tol {
        a[1]
    } else {
        t
    }
}
impl Net {
    fn newton<const N: usize>(
        &self,
        cell: &Cell,
        o: C,
        d: C,
        r: Range,
        x: &[D<N>],
        best: &mut f64,
    ) -> Result<Option<Root>> {
        let mid = |a: [f64; 2]| (a[0] + a[1]) * 0.5;
        let mut u = mid(cell.u);
        let mut v = mid(cell.v);
        let (i, j) = (self.u.span(u), self.v.span(v));
        let eval = |u: f64, v: f64| {
            self.cell(
                Jet2::<0>::x(D::constant(u)),
                Jet2::y(D::constant(v)),
                i,
                j,
                |k| Jet2::constant(D::constant(x[k].x)),
            )
        };
        let mut s = eval(u, v)?;
        let mut t = dot(minus(s.map(|a| a.v.x), o), d);
        for it in 0..24 {
            let f = minus(s.map(|a| a.v.x), plus(o, times(d, t)));
            let norm = length(f);
            *best = best.min(norm);
            let Some(lu) = Inverse::new([s.map(|a| a.x.x), s.map(|a| a.y.x), times(d, -1.)]) else {
                if norm <= r.tol(t) {
                    return Ok(Some(Root { u, v, t, it }));
                }
                return Ok(None);
            };
            let dt = lu.solve(f);
            let move_mm = (dt[0] * length(s.map(|a| a.x.x)))
                .abs()
                .max((dt[1] * length(s.map(|a| a.y.x))).abs())
                .max(dt[2].abs());
            if move_mm <= r.tol(t) && norm <= r.tol(t) {
                return Ok(Some(Root {
                    u: endpoints(u - dt[0], cell.u).clamp(cell.u[0], cell.u[1]),
                    v: endpoints(v - dt[1], cell.v).clamp(cell.v[0], cell.v[1]),
                    t: t - dt[2],
                    it: it + 1,
                }));
            }
            let mut alpha = 1.;
            let mut next = None;
            for _ in 0..14 {
                let a = endpoints(u - alpha * dt[0], cell.u);
                let b = endpoints(v - alpha * dt[1], cell.v);
                let h = t - alpha * dt[2];
                alpha *= 0.5;
                if a < cell.u[0] || a > cell.u[1] || b < cell.v[0] || b > cell.v[1] {
                    continue;
                }
                let sn = eval(a, b)?;
                if length(minus(sn.map(|p| p.v.x), plus(o, times(d, h)))) < norm {
                    next = Some((a, b, h, sn));
                    break;
                }
            }
            match next {
                Some(val) => (u, v, t, s) = val,
                None => return Ok(None),
            }
        }
        Ok(None)
    }
    fn search<const N: usize>(
        &self,
        o: C,
        d: C,
        r: Range,
        projection: bool,
        x: &[D<N>],
        cells: &[Cell],
    ) -> Result<Root> {
        let mut todo = vec![];
        for cell in cells {
            if let Some(t) = cell.near(o, d, r) {
                todo.push((t, 0, Cow::Borrowed(cell)))
            }
        }
        let mut best: Option<Root> = None;
        let mut residual = f64::INFINITY;
        let mut processed = 0usize;
        while !todo.is_empty() {
            todo.sort_unstable_by(|a, b| b.0.total_cmp(&a.0));
            let (near, depth, cell) = todo.pop().unwrap();
            if !projection && best.is_some_and(|a| near > a.t + r.tol(a.t)) {
                break;
            }
            processed += 1;
            let limit = |n| {
                issue("UNRESOLVED_ROOT", "Bezier subdivision limit reached")
                    .at("bestResidualMm", residual)
                    .at("pending", n)
            };
            if processed > 4096 {
                return Err(limit(todo.len() + 1));
            }
            let Some(unique) = cell.test(o, d) else {
                continue;
            };
            let hit = self.newton(&cell, o, d, r, x, &mut residual)?;
            if let Some(h) = hit {
                if r.contains(h.t) {
                    if let Some(q) = best {
                        let same = (h.u - q.u).abs() <= 1e-10 * (self.u.max() - self.u.min())
                            && (h.v - q.v).abs() <= 1e-10 * (self.v.max() - self.v.min());
                        if !same && projection {
                            return Err(issue(
                                "NON_UNIQUE_SAG",
                                "Multiple inverse projection branches",
                            ));
                        }
                        if !same && (h.t - q.t).abs() <= r.tol(h.t) {
                            return Err(issue(
                                "AMBIGUOUS_HIT",
                                "Different patch branches at the first hit",
                            ));
                        }
                        if h.t < q.t {
                            best = Some(h)
                        }
                    } else {
                        best = Some(h)
                    }
                }
                if unique {
                    continue;
                }
                if projection {
                    let s = self.spatial(D::constant(h.u), D::constant(h.v), x)?;
                    if Inverse::new([s.map(|a| a.x.x), s.map(|a| a.y.x), times(d, -1.)])
                        .is_none_or(|q| q.rcond <= 1e-12)
                    {
                        return Err(issue("SINGULAR_PROJECTION", "Singular patch projection"));
                    }
                }
            }
            if depth >= 20 {
                return Err(issue("UNRESOLVED_ROOT", "Bezier patch depth exceeded")
                    .at("pending", todo.len() + 1)
                    .at("bestResidualMm", residual));
            }
            for child in cell.children() {
                if let Some(t) = child.near(o, d, r) {
                    todo.push((t, depth + 1, Cow::Owned(child)))
                }
            }
        }
        best.ok_or_else(|| {
            if projection {
                issue("OUTSIDE_DOMAIN", "No point projects to requested xy")
            } else {
                issue("NO_HIT", "Ray misses patch")
            }
        })
    }

    fn implicit<const N: usize>(
        &self,
        ray: Ray<N>,
        x: &[D<N>],
        root: Root,
        projection: bool,
    ) -> Result<([D<N>; 3], f64)> {
        let [mut u, mut v, mut t] = [root.u, root.v, root.t].map(D::constant);
        let f = self.spatial(u, v, x)?;
        if !f.iter().all(|a| a.grad_ok()) {
            return Err(issue("NONSMOOTH", "Discontinuous patch tangent at a knot"));
        }
        let inv = Inverse::new([
            f.map(|a| a.x.x),
            f.map(|a| a.y.x),
            times(values(ray.d), -1.),
        ]);
        let rcond = inv.as_ref().map_or(0., |s| s.rcond);
        if rcond <= 1e-12 && projection {
            return Err(issue(
                "SINGULAR_PROJECTION",
                "Projection Jacobian is singular",
            ));
        }
        if let Some(inv) = inv {
            for k in 0..N {
                let rhs =
                    std::array::from_fn(|j| ray.o[j].d[k] + t.x * ray.d[j].d[k] - f[j].v.d[k]);
                [u.d[k], v.d[k], t.d[k]] = inv.solve(rhs)
            }
        }
        Ok(([u, v, t], rcond))
    }
    pub fn hit<const N: usize>(
        &self,
        ray: Ray<N>,
        range: Range,
        x: &[D<N>],
        tape: &mut Tape,
    ) -> Result<Event<N>> {
        let root = if tape.replay {
            Root::from(tape.take()?)
        } else {
            let k = self.points[0][2];
            if !tape.patches.contains_key(&k) {
                tape.patches.insert(k, self.cells(x)?);
            }
            let root = self.search(
                values(ray.o),
                values(ray.d),
                range,
                false,
                x,
                &tape.patches[&k],
            )?;
            tape.push(root.stored());
            root
        };
        let ([u, v, t], rc) = self.implicit(ray, x, root, false)?;
        let s = self.spatial(u, v, x)?;
        let n = self.normal(&s)?;
        let p = s.map(|q| q.v);
        let residual = length(minus(
            values(p),
            plus(values(ray.o), times(values(ray.d), t.x)),
        ));
        if !residual.is_finite() || residual > range.tol(t.x) {
            return Err(
                issue("UNRESOLVED_ROOT", "XYZ intersection residual").at("residualMm", residual)
            );
        }
        let incidence = dot(values(n), values(ray.d)).abs();
        let singular = if rc <= 1e-12 || incidence <= 1e-10 {
            Some(issue("SINGULAR_DERIVATIVE", "Ill-conditioned ray intersection").at("rcond", rc))
        } else if !s.iter().all(|a| a.hess_ok()) {
            Some(issue(
                "NONSMOOTH",
                "Discontinuous second derivatives at a knot",
            ))
        } else {
            None
        };
        Ok(Event {
            n,
            p,
            t,
            uv: Some([u, v]),
            iterations: root.it,
            rcond: rc,
            range,
            residual,
            incidence,
            singular,
        })
    }
    pub fn project<const N: usize>(&self, x: D<N>, y: D<N>, vars: &[D<N>]) -> Result<Jet2<N>> {
        Ok(self.project_on(x, y, vars, &self.cells(vars)?)?.0)
    }
    pub fn project_on<const N: usize>(
        &self,
        x: D<N>,
        y: D<N>,
        vars: &[D<N>],
        cells: &[Cell],
    ) -> Result<(Jet2<N>, f64)> {
        let ray = Ray {
            o: [x, y, D::default()],
            d: [D::default(), D::default(), D::constant(1.)],
        };
        let range = Range {
            lo: f64::NEG_INFINITY,
            hi: f64::INFINITY,
            scale: 1.,
        };
        let k = self.search(values(ray.o), values(ray.d), range, true, vars, cells)?;
        let ([u, v, _], _) = self.implicit(ray, vars, k, true)?;
        let [a, b, c] = self.spatial(u, v, vars)?;
        let det = a.x * b.y - a.y * b.x;
        let px = [b.y / det, -b.x / det];
        let py = [-a.y / det, a.x / det];
        let zx = c.x * px[0] + c.y * px[1];
        let zy = c.x * py[0] + c.y * py[1];
        let h = [
            c.xx - zx * a.xx - zy * b.xx,
            c.xy - zx * a.xy - zy * b.xy,
            c.yy - zx * a.yy - zy * b.yy,
        ];
        let bilinear = |s: [D<N>; 2], t: [D<N>; 2]| {
            s[0] * (h[0] * t[0] + h[1] * t[1]) + s[1] * (h[1] * t[0] + h[2] * t[1])
        };
        Ok((
            Jet2 {
                v: c.v,
                x: zx,
                y: zy,
                xx: bilinear(px, px),
                xy: bilinear(px, py),
                yy: bilinear(py, py),
            },
            self.orientation * det.x.signum(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        execute,
        nurbs::tests::n1,
        shape::tests::{call, check_gradients, close, metric},
    };
    use serde_json::json;
    #[test]
    fn n1_fixed_ray_and_projection() {
        let mut v = n1();
        v["op"] = json!("intersect");
        v["ray"] = json!({"o":[1.2,1.2,-2.],"d":[0.,0.,1.]});
        v["nOut"] = json!(1.5);
        v["interaction"] = json!("refract");
        let cols: Vec<String> = vec![
            "F.patch.1.1.logW".into(),
            "F.patch.1.1.z".into(),
            "F.patch.1.0.x".into(),
        ];
        check_gradients(
            &mut v,
            cols.clone(),
            vec![1.; 3],
            &[
                "t",
                "u",
                "v",
                "normal.z",
                "point.z",
                "outgoing.x",
                "opticalPath",
            ],
        );
        let a = call(&v);
        assert_eq!(a["conditionModel"], "scaledJacobianInf");
        assert!(a["rcond"].as_f64().is_some_and(|x| x > 0. && x <= 1.));
        let residual = a["residualMm"].as_f64().unwrap();
        assert!(residual <= a["residualToleranceMm"].as_f64().unwrap());
        close(
            &a["normalizedResidual"],
            residual / a["residualScaleMm"].as_f64().unwrap(),
            1e-25,
        );
        let t = metric(&a, "t");
        close(&t["value"], 2.4, 1e-11);
        close(&t["derivatives"][0], 2. / 35., 1e-11);
        close(&t["derivatives"][1], 0.4, 1e-11);
        v["op"] = json!("evalXY");
        v["x"] = json!(1.2);
        v["y"] = json!(1.2);
        check_gradients(
            &mut v,
            cols,
            vec![1.; 3],
            &["z", "zx", "zy", "zxy", "zxx", "zyy"],
        );
        let a = call(&v);
        close(&metric(&a, "z")["value"], 0.4, 1e-11);
        close(&metric(&a, "zx")["value"], 2. / 7., 1e-11);
        close(&metric(&a, "zy")["value"], 2. / 7., 1e-11);
    }
    #[test]
    fn folded_projection_and_nearest_forward_reverse() {
        let mut v = n1();
        v["shape"]["points"] = json!([
            [[1, 0, 0, 1], [-1, 0, 0.5, 1], [1, 0, 1, 1]],
            [[1, 1, 0, 1], [-1, 1, 0.5, 1], [1, 1, 1, 1]]
        ]);
        v["shape"]["U"] = json!([0, 0, 0, 1, 1, 1]);
        v["shape"]["degreeU"] = json!(2);
        v["op"] = json!("intersect");
        v["ray"] = json!({"o":[0.25,0.5,-2.],"d":[0,0,1]});
        close(&metric(&call(&v), "t")["value"], 2.25, 1e-11);
        v["ray"] = json!({"o":[0.25,0.5,2.],"d":[0,0,-1]});
        close(&metric(&call(&v), "t")["value"], 1.25, 1e-11);
        v["op"] = json!("evalXY");
        v["x"] = json!(0.25);
        v["y"] = json!(0.5);
        assert_eq!(execute(&v)["error"]["code"], "NON_UNIQUE_SAG");
        v["x"] = json!(0.);
        assert_eq!(execute(&v)["error"]["code"], "SINGULAR_PROJECTION");
        v["x"] = json!(2.);
        assert_eq!(execute(&v)["error"]["code"], "OUTSIDE_DOMAIN");
    }
    #[test]
    fn cubic_nonuniform_shared_edges_greville_linear_precision() {
        let mut v = n1();
        let knots = [-2., -2., -2., -2., -1., 2., 3., 3., 3., 3.];
        let g = (0..6)
            .map(|i| (knots[i + 1] + knots[i + 2] + knots[i + 3]) / 3.)
            .collect::<Vec<_>>();
        v["shape"]["points"] = json!(g
            .iter()
            .map(|&y| g
                .iter()
                .map(|&x| [x, y, x - 0.5 * y, 1.])
                .collect::<Vec<_>>())
            .collect::<Vec<_>>());
        for (k, t) in [("U", "degreeU"), ("V", "degreeV")] {
            v["shape"][k] = json!(knots);
            v["shape"][t] = json!(3)
        }
        v["op"] = json!("intersect");
        for [x, y] in [[-2., -2.], [-1., 2.], [3., 3.], [0.5, -1.2]] {
            v["ray"] = json!({"o":[x,y,-10.],"d":[0.,0.,1.]});
            let a = call(&v);
            close(&metric(&a, "t")["value"], 10. + x - 0.5 * y, 1e-11);
            close(&metric(&a, "normal.z")["value"], 2. / 3., 1e-11);
        }
        check_gradients(
            &mut v,
            vec!["F.patch.2.1.z".into(), "F.patch.3.2.logW".into()],
            vec![1., 1.],
            &["t", "normal.x", "normal.z"],
        );
    }
}
