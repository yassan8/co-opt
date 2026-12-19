//! The scalar pass isolates the first hit. AD reuses its root and
//! differentiates F=0 directly, including motion in both transverse axes.
use super::{
    design::*,
    forward::{add, dot, scale, unit, values, Dual as D, V},
    issue,
    shape::Shape,
    spatial::{Band, Jet2, Scalar, I},
    Issue, Result,
};
use serde_json::{json, Value};
mod contact;
mod meridian;
#[derive(Clone, Copy)]
pub struct Ray<const N: usize> {
    pub o: V<N>,
    pub d: V<N>,
}
#[derive(Clone, Copy)]
pub struct Range {
    pub lo: f64,
    pub hi: f64,
    pub scale: f64,
}
impl Range {
    pub fn read(v: &Value, scale: f64) -> Result<Self> {
        let [lo, hi] = match v.get("range") {
            Some(r) => fixed(r, "range")?,
            None => [0., 1e5],
        };
        if lo > hi {
            return Err(invalid("range is [min,max] in mm"));
        }
        Ok(Self { lo, hi, scale })
    }
    pub fn scale_mm(self, t: f64) -> f64 {
        self.scale.max(t.abs()).max(1.)
    }
    pub fn tol(self, t: f64) -> f64 {
        1e-10 + 1e-12 * self.scale_mm(t)
    }
    pub fn contains(self, t: f64) -> bool {
        t >= self.lo && t <= self.hi
    }
}
pub struct Event<const N: usize> {
    pub t: D<N>,
    pub p: V<N>,
    pub n: V<N>,
    pub uv: Option<[D<N>; 2]>,
    pub iterations: usize,
    pub residual: f64,
    pub incidence: f64,
    pub rcond: f64,
    pub range: Range,
    pub singular: Option<Issue>,
}
impl<const N: usize> Event<N> {
    pub fn meta(&self) -> Value {
        json!({"tMm":self.t.x,"pointMm":values(self.p),"normal":values(self.n),
        "uv":self.uv.map(|a|a.map(|x|x.x)),"iterations":self.iterations,"residualMm":self.residual,
        "absCosIncidence":self.incidence,"branch":"firstInRange","issue":self.singular,
        "rcond":self.rcond,"conditionModel":if self.uv.is_some(){"scaledJacobianInf"}else{"normalProjection"},
        "residualScaleMm":self.range.scale_mm(self.t.x),
        "normalizedResidual":self.residual/self.range.scale_mm(self.t.x),
        "residualToleranceMm":self.range.tol(self.t.x)})
    }
}
impl Shape {
    fn root<const N: usize>(
        &self,
        o: [f64; 3],
        d: [f64; 3],
        r: Range,
        x: &[D<N>],
    ) -> Result<(f64, usize, Option<meridian::Sag>)> {
        if let Some((t, n, p)) = meridian::first(self, o, d, r, x) {
            return Ok((t, n, Some(p)));
        }
        // Keep diagnostics for the direct axial formula in interval_root.
        if (d[0] != 0. || d[1] != 0.) && meridian::excludes_conic(self, o, d, r, x) {
            return Err(issue("NO_HIT", "No real root in the trace range"));
        }
        self.interval_root(o, d, r, x).map(|(t, n)| (t, n, None))
    }
    fn interval_root<const N: usize>(
        &self,
        o: [f64; 3],
        d: [f64; 3],
        r: Range,
        x: &[D<N>],
    ) -> Result<(f64, usize)> {
        let eval = |t: f64| -> Result<(f64, f64)> {
            let s = self.eval(
                Jet2::<0>::x(D::constant(o[0] + t * d[0])),
                Jet2::y(D::constant(o[1] + t * d[1])),
                |k| Jet2::c(x[k].x),
            )?;
            Ok((o[2] + t * d[2] - s.v.x, d[2] - d[0] * s.x.x - d[1] * s.y.x))
        };
        // A vertical ray has at most one hit on a graph.
        if d[0] == 0. && d[1] == 0. {
            let t = -eval(0.)?.0 / d[2];
            return if r.contains(t) {
                Ok((t, 0))
            } else {
                Err(issue("NO_HIT", "Height outside trace range"))
            };
        }
        let mut count = 0usize;
        let mut best = f64::INFINITY;
        let mut pending = vec![(r.lo, r.hi, 0u8)];
        while let Some((mut a, mut b, depth)) = pending.pop() {
            count += 1;
            if count > 4096 || depth > 64 {
                return Err(issue("UNRESOLVED_ROOT", "Graph subdivision limit")
                    .at("pending", pending.len() + 1)
                    .at("bestResidualMm", best));
            }
            let axis = |i| Band::axis(o[i], I(a, b), d[i]);
            let enclosure = match self.eval(axis(0), axis(1), |k| Band::c(x[k].x)) {
                Ok(z) => axis(2) - z,
                Err(e) if e.code == "OUTSIDE_DOMAIN" => continue,
                Err(e) => return Err(e),
            };
            if !enclosure.v.zero() {
                continue;
            }
            let left = eval(a);
            let right = eval(b);
            let mut mid = a + (b - a) * 0.5;
            let tol = r.tol(mid);
            if let (Ok((fa, da)), Ok((fb, db))) = (left, right) {
                best = best.min(fa.abs()).min(fb.abs());
                // Only accept an endpoint without a bracket at machine
                // precision. A small residual alone is unsafe near tangencies.
                if fa == 0. && (da.abs() > 1e-14 || a == r.lo || b - a <= tol) {
                    return Ok((a, count));
                }
                if !enclosure.d.zero() && !enclosure.partial {
                    if fb == 0. {
                        return Ok((b, count));
                    }
                    if fa.is_sign_positive() == fb.is_sign_positive() {
                        continue;
                    }
                    // Safeguarded Newton steps inside a certified monotone interval.
                    let mut t = if da.abs() > 1e-15 { a - fa / da } else { mid };
                    if t <= a || t >= b || !t.is_finite() {
                        t = mid
                    }
                    for i in 0..88 {
                        let (f, df) = eval(t)?;
                        best = best.min(f.abs());
                        if f == 0.
                            || (f.abs() <= r.tol(t)
                                && (b - a <= r.tol(t) || (f / df).abs() <= r.tol(t)))
                        {
                            // A final safeguarded correction matters when a
                            // small OPD is formed from long optical paths.
                            let u = t - f / df;
                            if f != 0.
                                && u >= a
                                && u <= b
                                && u != t
                                && eval(u).is_ok_and(|(q, _)| q.abs() < f.abs())
                            {
                                return Ok((u, i + 1));
                            }
                            return Ok((t, i + 1));
                        }
                        if f.is_sign_positive() == fa.is_sign_positive() {
                            a = t
                        } else {
                            b = t
                        }
                        let next = t - f / df;
                        t = if i < 24 && next > a && next < b {
                            next
                        } else {
                            a + (b - a) * 0.5
                        };
                    }
                    return Err(issue("UNRESOLVED_ROOT", "Root bracket failed to converge")
                        .at("bestResidualMm", best)
                        .at("pending", pending.len() + 1));
                }
                // Include stationary contacts. Do not use residual-only
                // acceptance to step past an unproved neighbouring root.
                if b - a <= tol {
                    let mut best_t = if fa.abs() < fb.abs() { a } else { b };
                    let mut best_f = fa.abs().min(fb.abs());
                    if da * db <= 0. && da != db {
                        mid = (a + (b - a) * da / (da - db)).clamp(a, b)
                    }
                    if let Ok((f, _)) = eval(mid) {
                        if f.abs() <= best_f {
                            best_f = f.abs();
                            best_t = mid
                        }
                    }
                    if best_f <= tol {
                        return Ok((best_t, count));
                    }
                }
            }
            if mid <= a || mid >= b || b - a <= tol * 0.125 {
                return Err(issue("UNRESOLVED_ROOT", "Unable to certify the first root")
                    .at("pending", pending.len() + 1)
                    .at("bestResidualMm", best));
            }
            pending.push((mid, b, depth + 1));
            pending.push((a, mid, depth + 1));
        }
        Err(issue("NO_HIT", "No real root in the trace range"))
    }

    pub fn intersect<const N: usize>(
        &self,
        ray: Ray<N>,
        r: Range,
        x: &[D<N>],
        tape: &mut Tape,
    ) -> Result<Event<N>> {
        self.intersect_graph_or_patch(ray, r, x, tape, false)
    }
    // Only an auxiliary stop equation may use the continuation of a graph
    // behind a proven aperture clip. Never extend the clear ray or an XYZ patch.
    pub(super) fn intersect_graph_or_patch<const N: usize>(
        &self,
        ray: Ray<N>,
        r: Range,
        x: &[D<N>],
        tape: &mut Tape,
        after_clip: bool,
    ) -> Result<Event<N>> {
        if let super::shape::Base::Patch(net) = &self.base {
            return net
                .hit(ray, r, x, tape)
                .map_err(|e| e.at("surfaceId", self.id.as_str()));
        }
        let (t, it, contact) = if tape.replay {
            let a = tape.take()?;
            (a[0], a[3] as usize, None)
        } else {
            let o = values(ray.o);
            let d = values(ray.d);
            let (t, n, contact) = self
                .root(o, d, r, x)
                .or_else(|err| {
                    if !after_clip || err.code != "NO_HIT" {
                        return Err(err);
                    }
                    // Outside the clear apertures, adjacent sags can cross.
                    // Use the nearest root in the reverse direction. Store signed
                    // t so implicit AD replays the same equation on the original ray.
                    self.root(o, d.map(|a| -a), r, x)
                        .map(|(t, n, contact)| (-t, n, contact))
                        .map_err(|_| err)
                })
                .map_err(|e| e.at("surfaceId", self.id.as_str()))?;
            tape.push([t, 0., 0., n as f64]);
            (t, n, contact)
        };
        let uncorrected = add(ray.o, ray.d.map(|v| v * t));
        // Use the inexpensive analytic slope only for scalar boundary
        // searches. At a reported intercept use the same spatial arithmetic
        // with or without AD to avoid last-bit changes after undo/redo.
        let f = if let Some(h) = contact.filter(|_| N == 0 && tape.boundary_probe) {
            Jet2 {
                v: D::constant(h.z),
                x: uncorrected[0] * h.slope + h.xy[0],
                y: uncorrected[1] * h.slope + h.xy[1],
                ..Jet2::default()
            }
        } else if let Some(hit) = contact::at(self, uncorrected[0], uncorrected[1], x) {
            hit
        } else {
            self.spatial(uncorrected[0], uncorrected[1], x)?
        };
        graph_event(&self.id, ray, r, t, it, uncorrected, f)
    }
}

// Newton stop probes have two independent launch coordinates. Use the
// same root, slope, implicit derivative and normal as the general trace.
// A disputed root or a singular hit always goes back to the full solver.
#[inline]
pub(super) fn conic_probe(
    ray: Ray<2>,
    r: Range,
    c: f64,
    k: f64,
    tape: &mut Tape,
) -> Option<Event<2>> {
    let (t, it, _) = meridian::conic(values(ray.o), values(ray.d), r, c, k)?;
    let u = add(ray.o, ray.d.map(|v| v * t));
    let f = contact::conic(u[0], u[1], D::constant(c), D::constant(k))?;
    let event = graph_event("", ray, r, t, it, u, f).ok()?;
    if event.singular.is_some() {
        return None;
    }
    tape.push([t, 0., 0., it as f64]);
    Some(event)
}

#[inline(always)]
fn graph_event<const N: usize>(
    id: &str,
    ray: Ray<N>,
    r: Range,
    t: f64,
    it: usize,
    uncorrected: V<N>,
    f: Jet2<N>,
) -> Result<Event<N>> {
    let residual = (uncorrected[2].x - f.v.x).abs();
    if residual > r.tol(t) || !residual.is_finite() {
        return Err(issue("UNRESOLVED_ROOT", "Residual above tolerance").at("residualMm", residual));
    }
    if !f.grad_ok() {
        return Err(issue("SINGULAR_DERIVATIVE", "Surface normal is undefined")
            .at("surfaceId", id)
            .at("tMm", t));
    }
    let g = [-f.x, -f.y, D::constant(1.)];
    let den = dot(g, ray.d).x;
    let incidence = den.abs() / dot(g, g).x.sqrt();
    let singular = if incidence <= 1e-10 {
        Some(issue("SINGULAR_DERIVATIVE", "Tangency or multiple root").at("surfaceId", id))
    } else if !f.hess_ok() {
        Some(issue("NONSMOOTH", "Undefined second derivative").at("surfaceId", id))
    } else {
        None
    };
    let dt = if incidence <= 1e-10 {
        [0.; N]
    } else {
        (f.v - uncorrected[2]).d.map(|a| a / den)
    };
    let t = D { x: t, d: dt };
    let mut p = add(ray.o, scale(ray.d, t));
    // Reconstruct the axial value on the surface after the implicit
    // update, retaining the full derivative of the moving intercept.
    p[2].x = f.v.x;
    let mut sx = f.x;
    let mut sy = f.y;
    for k in 0..N {
        sx.d[k] += (f.xx.x * ray.d[0].x + f.xy.x * ray.d[1].x) * dt[k];
        sy.d[k] += (f.xy.x * ray.d[0].x + f.yy.x * ray.d[1].x) * dt[k];
    }
    Ok(Event {
        p,
        t,
        n: unit([-sx, -sy, D::constant(1.)])?,
        uv: None,
        residual,
        iterations: it,
        // A signed normal displacement dt * |n.d| on a graph.
        rcond: incidence,
        range: r,
        incidence,
        singular,
    })
}
#[derive(Clone, Copy, PartialEq)]
pub enum Action {
    Pass,
    Reflect,
    Refract,
}
impl Action {
    pub fn parse(v: &Value) -> Result<Self> {
        match v.get("interaction") {
            None => Ok(if v.get("nOut").is_some() {
                Self::Refract
            } else {
                Self::Pass
            }),
            Some(a) => match a.as_str() {
                Some("reflect") => Ok(Self::Reflect),
                Some("refract") => Ok(Self::Refract),
                Some("pass") => Ok(Self::Pass),
                _ => Err(invalid("Expected pass, reflect or refract")),
            },
        }
    }
}
pub fn exit<const N: usize>(
    d: V<N>,
    event: &mut Event<N>,
    action: Action,
    n_in: D<N>,
    n_out: D<N>,
) -> Result<V<N>> {
    exit_direction(d, event.n, action, n_in, n_out, &mut event.singular)
}

pub(super) fn exit_direction<const N: usize>(
    d: V<N>,
    mut n: V<N>,
    action: Action,
    n_in: D<N>,
    n_out: D<N>,
    singular: &mut Option<Issue>,
) -> Result<V<N>> {
    if action == Action::Pass {
        return Ok(d);
    }
    if dot(n, d).x > 0. {
        n = n.map(|v| -v)
    }
    let mu = -dot(n, d);
    let ray = if action == Action::Reflect {
        add(d, scale(n, mu * 2.))
    } else {
        if !(n_in.x > 0. && n_out.x > 0.) {
            return Err(invalid("Refractive indices must be positive"));
        }
        let eta = n_in / n_out;
        let disc = D::constant(1.) - eta.sq() * (D::constant(1.) - mu.sq());
        if disc.x < 0. {
            return Err(issue(
                "TOTAL_INTERNAL_REFLECTION",
                "Transmission has no real solution",
            )
            .at("discriminant", disc.x));
        }
        let g = if disc.x <= 1e-12 {
            *singular = Some(issue("SINGULAR_DERIVATIVE", "Critical angle"));
            D::constant(disc.x.sqrt())
        } else {
            disc.sqrt()
        };
        add(scale(d, eta), scale(n, eta * mu - g))
    };
    if (dot(ray, ray).x - 1.).abs() > 1e-9 {
        return Err(issue("INVALID_DIRECTION", "Non-unit exit direction"));
    }
    unit(ray)
}
pub fn vec_keys(b: &mut Book, id: &str, v: [f64; 3], unit: &str) -> Result<[Key; 3]> {
    let mut keys = [0; 3];
    for (i, k) in ["x", "y", "z"].into_iter().enumerate() {
        keys[i] = b.add(format!("{id}.{k}"), v[i], unit)?
    }
    Ok(keys)
}
struct One {
    shape: Shape,
    range: Range,
    origin: [Key; 3],
    direction: [Key; 3],
    action: Action,
    nin: Key,
    nout: Key,
    aperture: Option<super::train::Aperture>,
}
impl Problem for One {
    fn run<const N: usize>(&self, x: &[D<N>], tape: &mut Tape) -> Result<Output<N>> {
        let ray = Ray {
            o: self.origin.map(|k| x[k]),
            d: unit(self.direction.map(|k| x[k]))?,
        };
        let mut hit = self.shape.intersect(ray, self.range, x, tape)?;
        if let Some(ap) = &self.aperture {
            let clearance = ap.limit(hit.p, x);
            if clearance < 0. {
                return Err(issue("BLOCKED", "Aperture rejects the first hit")
                    .at("surfaceId", self.shape.id.as_str())
                    .at("hit", hit.meta()));
            }
            if clearance.abs() <= self.range.tol(hit.t.x) {
                hit.singular = Some(
                    issue("NONSMOOTH", "Ray on aperture boundary")
                        .at("surfaceId", self.shape.id.as_str()),
                )
            }
        }
        let out = exit(ray.d, &mut hit, self.action, x[self.nin], x[self.nout])
            .map_err(|e| e.at("surfaceId", self.shape.id.as_str()))?;
        let mut q = Output::new(hit.meta());
        q.meta["surfaceId"] = json!(self.shape.id);
        q.add("t", hit.t, "mm");
        q.vector("point", hit.p, "mm");
        q.vector("normal", hit.n, "1");
        if let Some([u, v]) = hit.uv {
            q.add("u", u, "1");
            q.add("v", v, "1")
        }
        q.vector("outgoing", out, "1");
        q.add(
            "opticalPath",
            x[self.nin] * hit.t * if hit.t.x < 0. { -1. } else { 1. },
            "mm",
        );
        if let Some(err) = hit.singular {
            q.invalidate(err)
        }
        Ok(q)
    }
}
pub fn api(v: &Value) -> Result<Value> {
    let mut b = Book::default();
    let shape = Shape::compile(v, &mut b)?;
    let ray = &v["ray"];
    only(ray, &["o", "d"])?;
    let origin = vec_keys(&mut b, "ray.o", fixed(&ray["o"], "o")?, "mm")?;
    let direction = vec_keys(&mut b, "ray.d", fixed(&ray["d"], "d")?, "1")?;
    let action = Action::parse(v)?;
    let n = number(v, "nIn", 1.)?;
    let m = if action == Action::Refract {
        finite(&v["nOut"], "nOut")?
    } else {
        n
    };
    if !(n > 0. && m > 0.) {
        return Err(invalid("Expected positive indices"));
    }
    let nin = b.add("nIn", n, "1")?;
    let nout = b.add("nOut", m, "1")?;
    let aperture = super::train::Aperture::read(&mut b, &shape.id, &v["aperture"])?;
    let q = One {
        aperture,
        shape,
        origin,
        direction,
        nin,
        nout,
        action,
        range: Range::read(v, 1.)?,
    };
    solve(&b, &q, v)
}
#[cfg(test)]
mod tests {
    use super::super::shape::tests::{call, check_gradients, close, graph, metric};
    use super::*;
    #[test]
    fn i1_intersection_and_refraction() {
        let i = &super::super::tests::cases()["sagRay"];
        let mut v = graph(
            json!({"kind":"plane"}),
            json!([{"kind":"xy","id":"xy","Lx":1,"Ly":1,"terms":[{"i":1,"j":1,"a":i["a"]}]}]),
            0.,
            0.,
        );
        v["op"] = json!("intersect");
        v["ray"] = json!({"o":i["o"],"d":i["d"]});
        v["range"] = json!([0., 30.]);
        v["nOut"] = json!(1.5);
        v["nIn"] = json!(1.);
        check_gradients(
            &mut v,
            vec![
                "S07.xy.xy.1.1".into(),
                "ray.o.x".into(),
                "ray.d.y".into(),
                "nOut".into(),
            ],
            vec![0.01, 1., 0.1, 1.],
            &[
                "t",
                "point.x",
                "normal.z",
                "outgoing.x",
                "outgoing.y",
                "outgoing.z",
                "opticalPath",
            ],
        );
        let a = call(&v);
        assert_eq!(a["conditionModel"], "normalProjection");
        assert!(a["rcond"].as_f64().is_some_and(|x| x > 0. && x <= 1.));
        let residual = a["residualMm"].as_f64().unwrap();
        assert!(residual <= a["residualToleranceMm"].as_f64().unwrap());
        close(
            &a["normalizedResidual"],
            residual / a["residualScaleMm"].as_f64().unwrap(),
            1e-25,
        );
        let t = metric(&a, "t");
        close(&t["value"], i["t"].as_f64().unwrap(), 1e-9);
        close(&t["derivatives"][0], i["dt_da"].as_f64().unwrap(), 1e-10);
        println!("I1 {t}");
        v["interaction"] = json!("reflect");
        check_gradients(
            &mut v,
            vec!["S07.xy.xy.1.1".into()],
            vec![1.],
            &["outgoing.x", "outgoing.y", "outgoing.z"],
        );
    }
    #[test]
    fn nearest_tangent_and_total_internal_reflection() {
        let mut v = graph(
            json!({"kind":"plane"}),
            json!([{"kind":"xy","id":"a","Lx":1,"Ly":1,"terms":[{"i":2,"j":0,"a":1.}]}]),
            0.,
            0.,
        );
        v["op"] = json!("intersect");
        v["ray"] = json!({"o":[-2.,0.,1.],"d":[1.,0.,0.]});
        v["range"] = json!([0., 4.]);
        v["gradient"] = json!({"mode":"adRequired","variables":["S07.a.xy.2.0"]});
        close(&call(&v)["tMm"], 1., 1e-9);
        v["ray"]["o"][2] = json!(0.);
        let a = call(&v);
        close(&a["tMm"], 2., 1e-9);
        assert_eq!(a["issue"]["code"], "SINGULAR_DERIVATIVE");
        assert!(metric(&a, "t")["derivatives"][0].is_null());
        v["ray"] = json!({"o":[0.,0.,-1.],"d":[1.,0.,0.5]});
        v["shape"]["deformations"] = json!([]);
        v["nIn"] = json!(1.5);
        v["nOut"] = json!(1.);
        v["gradient"] = json!({"mode":"adRequired","variables":["nIn"]});
        assert_eq!(api(&v).unwrap_err().code, "TOTAL_INTERNAL_REFLECTION");
        v["ray"]["d"] = json!([2., 0., 5f64.sqrt()]);
        let a = call(&v);
        assert_eq!(a["issue"]["code"], "SINGULAR_DERIVATIVE");
    }
}
