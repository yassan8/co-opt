//! Sampled extrema are estimates. Independently sample the axial vertex,
//! both aperture rims, internal knot lines and Cartesian interiors.
use super::{
    design::*,
    forward::Dual as D,
    issue,
    shape::{Component, Shape},
    Result,
};
use serde_json::{json, Value};
use std::f64::consts::TAU;
pub type Pt = [f64; 2];
#[derive(Clone)]
pub struct Disk {
    pub center: Pt,
    pub outer: f64,
    pub inner: f64,
    pub cuts: [Vec<f64>; 2],
    pub spec: Value,
}
impl Disk {
    pub fn read(v: &Value) -> Result<Self> {
        let a = &v["domain"];
        only(
            a,
            &[
                "kind",
                "centerMm",
                "outerRadiusMm",
                "innerRadiusMm",
                "measure",
            ],
        )?;
        if !matches!(a["kind"].as_str(), Some("mechanical" | "effective")) {
            return Err(invalid("Specify mechanical or effective aperture"));
        }
        if a.get("measure")
            .is_some_and(|t| t != "actual" && t != "projected")
        {
            return Err(invalid("Specify actual or projected area"));
        }
        let center = if let Some(c) = a.get("centerMm") {
            fixed(c, "centerMm")?
        } else {
            [0.; 2]
        };
        let outer = finite(&a["outerRadiusMm"], "outerRadiusMm")?;
        let inner = number(a, "innerRadiusMm", 0.)?;
        if inner < 0. || outer <= inner {
            return Err(invalid("Invalid aperture radii"));
        }
        Ok(Self {
            center,
            outer,
            inner,
            cuts: [vec![], vec![]],
            spec: a.clone(),
        })
    }
    pub fn knots(&mut self, s: &Shape) -> Result<()> {
        for c in &s.comps {
            if let Component::Height(net) = c {
                let [a, b, c, d] = net.rect.unwrap();
                for (j, (axis, lo, hi)) in [(&net.u, a, b), (&net.v, c, d)].into_iter().enumerate()
                {
                    if self.center[j] - self.outer < lo || self.center[j] + self.outer > hi {
                        return Err(issue("OUTSIDE_DOMAIN", "Aperture exceeds height chart")
                            .at("surfaceId", s.id.as_str()));
                    }
                    self.cuts[j]
                        .extend(axis.breaks().map(|q| {
                            lo + (q - axis.min()) * (hi - lo) / (axis.max() - axis.min())
                        }));
                }
            }
        }
        Ok(())
    }
    pub fn xy(&self, uv: Pt) -> Pt {
        std::array::from_fn(|i| self.center[i] + self.outer * uv[i])
    }
    fn radius(&self, p: Pt) -> f64 {
        (p[0] - self.center[0]).hypot(p[1] - self.center[1])
    }
    pub fn contains(&self, p: Pt) -> bool {
        let r = self.radius(p);
        r <= self.outer * (1. + 4e-15) && r >= self.inner * (1. - 4e-15)
    }
    fn project(&self, p: Pt, rim: bool) -> Pt {
        let r = self.radius(p);
        let d = if rim {
            self.outer
        } else {
            r.clamp(self.inner, self.outer)
        };
        if d == r {
            return p;
        }
        if r == 0. {
            return [self.center[0] + d, self.center[1]];
        }
        std::array::from_fn(|i| self.center[i] + d * (p[i] - self.center[i]) / r)
    }
    fn sample(&self, n: usize, m: usize, mut visit: impl FnMut(Pt) -> Result<()>) -> Result<()> {
        let grid = |i: usize| 2. * i as f64 / (n - 1) as f64 - 1.;
        if self.contains([0.; 2]) {
            visit([0.; 2])?
        }
        for i in 0..n {
            for j in 0..n {
                let p = self.xy([grid(i), grid(j)]);
                if self.contains(p) {
                    visit(p)?
                }
            }
        }
        for radius in [self.outer, self.inner] {
            if radius == 0. {
                continue;
            }
            for i in 0..m {
                let (s, c) = (TAU * i as f64 / m as f64).sin_cos();
                visit([self.center[0] + radius * c, self.center[1] + radius * s])?
            }
        }
        for (i, cuts) in self.cuts.iter().enumerate() {
            for &t in cuts {
                let h = t - self.center[i];
                if h.abs() > self.outer {
                    continue;
                }
                let outer = (self.outer * self.outer - h * h).max(0.).sqrt();
                let inner = (self.inner * self.inner - h * h).max(0.).sqrt();
                for j in 0..n {
                    let f = j as f64 / (n - 1) as f64;
                    for side in [-1., 1.] {
                        let mut p = self.center;
                        p[i] = t;
                        p[1 - i] += side * (inner + f * (outer - inner));
                        visit(p)?;
                        for s in [-1., 1.] {
                            let mut q = p;
                            q[i] += self.outer * s * 1e-9;
                            if self.contains(q) {
                                visit(q)?
                            }
                        }
                    }
                }
                for &b in &self.cuts[1 - i] {
                    let mut q = self.center;
                    q[i] = t;
                    q[1 - i] = b;
                    if self.contains(q) {
                        visit(q)?
                    }
                }
            }
        }
        Ok(())
    }
}
#[derive(Clone, Copy)]
pub struct Metric {
    pub id: &'static str,
    pub min: bool,
    pub rim: bool,
    pub unit: &'static str,
}
impl Metric {
    pub const fn new(id: &'static str, min: bool, unit: &'static str) -> Self {
        Self {
            id,
            min,
            rim: false,
            unit,
        }
    }
    pub const fn edge(id: &'static str, min: bool) -> Self {
        Self {
            id,
            min,
            rim: true,
            unit: "mm",
        }
    }
}
#[derive(Clone, Copy)]
struct Winner {
    p: Pt,
    q: f64,
    tie: bool,
    skipped: usize,
}
impl Winner {
    fn new() -> Self {
        Self {
            p: [0.; 2],
            q: f64::NEG_INFINITY,
            tie: false,
            skipped: 0,
        }
    }
    fn update(&mut self, p: Pt, x: f64, r: f64) {
        if !x.is_finite() {
            self.skipped += 1;
            return;
        }
        if self.q.is_finite() && (self.q - x).abs() <= 1e-12 * (1. + x.abs()) {
            self.tie |= (p[0] - self.p[0]).hypot(p[1] - self.p[1]) > 1e-4 * r;
            if x > self.q {
                self.q = x;
                self.p = p
            }
        } else if x > self.q {
            self.q = x;
            self.p = p;
            self.tie = false
        }
    }
}
pub struct Peak {
    pub p: Pt,
    pub tie: bool,
    pub ok: bool,
}
pub fn search<const K: usize>(
    tape: &mut Tape,
    domain: &Disk,
    metrics: [Metric; K],
    mut sample: impl FnMut(Pt) -> Result<[f64; K]>,
) -> Result<(Vec<Peak>, Value)> {
    if tape.replay {
        let mut peaks = vec![];
        for _ in 0..K {
            let [a, b, t, f] = tape.take()?;
            peaks.push(Peak {
                p: [a, b],
                tie: t != 0.,
                ok: f != 0.,
            })
        }
        return Ok((peaks, Value::Null));
    }
    let signs = metrics.map(|m| if m.min { -1. } else { 1. });
    let mut count = 0usize;
    let mut eval = |p: Pt| -> Result<[f64; K]> {
        count += 1;
        if count > 262144 {
            return Err(issue("UNRESOLVED_EXTREMUM", "Surface grid limit").at("samples", count));
        }
        sample(p).map_err(|e| e.at("xyMm", json!(p)))
    };
    let mut grid = |n, m| -> Result<[Winner; K]> {
        let mut a = [Winner::new(); K];
        domain.sample(n, m, |p| {
            let q = eval(p)?;
            for j in 0..K {
                if !metrics[j].rim
                    || (domain.radius(p) - domain.outer).abs() <= domain.outer * 1e-13
                {
                    a[j].update(p, q[j] * signs[j], domain.outer)
                }
            }
            Ok(())
        })?;
        Ok(a)
    };
    let coarse = grid(33, 128)?;
    let fine = grid(65, 256)?;
    let mut peaks = vec![];
    let mut detail = json!({});
    for j in 0..K {
        let mut w = fine[j];
        let mut step = domain.outer / 32.;
        let mut delta = 0.;
        let mut it = 0;
        if w.q.is_finite() {
            while step > domain.outer * 1e-8 && it < 48 {
                it += 1;
                let start = w;
                let [a, b] = w.p;
                for (u, v) in [
                    (1., 0.),
                    (-1., 0.),
                    (0., 1.),
                    (0., -1.),
                    (-1., -1.),
                    (1., 1.),
                    (-1., 1.),
                    (1., -1.),
                ] {
                    let p = domain.project([a + step * u, b + step * v], metrics[j].rim);
                    let q = eval(p)?[j];
                    w.update(p, q * signs[j], domain.outer)
                }
                delta = w.q - start.q;
                if delta <= 1e-14 * (1. + w.q.abs()) {
                    step *= 0.5
                }
            }
        }
        let ok = w.q.is_finite();
        if !ok {
            w.p = domain.xy([1., 0.])
        }
        tape.push([w.p[0], w.p[1], u8::from(w.tie) as f64, u8::from(ok) as f64]);
        peaks.push(Peak {
            p: w.p,
            tie: w.tie,
            ok,
        });
        detail[metrics[j].id] = json!({"unit":metrics[j].unit,"value":w.q*signs[j],"xyMm":w.p,
            "coarse":coarse[j].q*signs[j],"fine":fine[j].q*signs[j],"gridDelta":(fine[j].q-coarse[j].q).abs(),
            "coarseXY":coarse[j].p,"fineXY":fine[j].p,"refinements":it,"lastChange":delta,"stepMm":step,"limitReached":it==48,
            "tied":w.tie,"undefinedSamples":w.skipped});
    }
    Ok((
        peaks,
        json!({"estimated":true,"grid":[33,65],"rim":[128,256],"evaluations":count,"metrics":detail}),
    ))
}
pub fn emit<const N: usize>(out: &mut Output<N>, m: Metric, peak: &Peak, val: D<N>) {
    out.add(m.id, val, m.unit);
    if !peak.ok || peak.tie {
        out.flag(
            issue(
                "NONSMOOTH",
                if !peak.ok {
                    "No regular samples"
                } else {
                    "Extremum attained at multiple locations"
                },
            )
            .at("xyMm", json!(peak.p)),
        )
    }
}
