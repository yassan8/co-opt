//! Solve two launch-plane coordinates, two object slopes, or all four
//! together. Only the converged optical equations are differentiated.
use super::{
    design::*,
    forward::{sub, unit, values, Dual as D, V},
    intersect::Ray,
    issue,
    train::{Face, Field, Frame, System, TraceTarget},
    Result,
};
use serde_json::{json, Value};
mod prefix;
pub(super) use prefix::Prefix;
type Four = [f64; 4];
type Mat = [Four; 4];
pub struct Stop {
    pub at: usize,
    pub(super) center: [Key; 2],
}
impl Stop {
    pub fn read(b: &mut Book, v: &Value, faces: &[Face], domain: &str) -> Result<Option<Self>> {
        if domain != "stop" {
            if v.get("stopSurfaceId").is_some() || v.get("stopCenterMm").is_some() {
                return Err(issue(
                    "INVALID_SAMPLING",
                    "Only a stop-domain pupil accepts a stop target",
                ));
            }
            return Ok(None);
        }
        let id = v["stopSurfaceId"].as_str().unwrap_or("");
        let at = faces.iter().position(|f| f.shape.id == id).ok_or_else(|| {
            issue("INVALID_SAMPLING", "Specify the target stopSurfaceId").at("surfaceId", id)
        })?;
        let [a, c] = if let Some(d) = v.get("stopCenterMm") {
            fixed(d, "stopCenterMm")?
        } else {
            faces[at].aperture.as_ref().map_or([0.; 2], |ap| ap.center)
        };
        Ok(Some(Self {
            at,
            center: [
                b.add("pupil.stop.x", a, "mm")?,
                b.add("pupil.stop.y", c, "mm")?,
            ],
        }))
    }
}
#[derive(Default, Clone)]
pub struct Report {
    pub count: usize,
    iterations: usize,
    max: f64,
    worst: f64,
    reseeds: usize,
    reductions: usize,
    pub(super) stop_recoveries: usize,
    pub(super) front_shadows: usize,
    pub(super) last_residual: f64,
}
impl Report {
    #[cfg(feature = "native-rayon")]
    pub(super) fn record_device(&mut self, iterations: usize, residual: f64, rc: f64) {
        self.worst = if self.count == 0 {
            rc
        } else {
            self.worst.min(rc)
        };
        self.count += 1;
        self.max = self.max.max(residual);
        self.last_residual = residual;
        self.iterations += iterations;
    }
    #[cfg(feature = "native-rayon")]
    pub(super) fn merge(&mut self, other: &Self) {
        if other.count > 0 {
            self.worst = if self.count == 0 {
                other.worst
            } else {
                self.worst.min(other.worst)
            };
            self.last_residual = other.last_residual;
        }
        self.count += other.count;
        self.iterations += other.iterations;
        self.max = self.max.max(other.max);
        self.reseeds += other.reseeds;
        self.reductions += other.reductions;
        self.stop_recoveries += other.stop_recoveries;
        self.front_shadows += other.front_shadows;
    }
    pub fn meta(&self) -> Value {
        json!({"solves":self.count,"iterations":self.iterations,"initialGuessRetries":self.reseeds,"backtracks":self.reductions,"recoveredStopAims":self.stop_recoveries,"frontShadows":self.front_shadows,"maximumResidualMm":self.max,"minimumRcond":if self.count>0{Some(self.worst)}else{None}})
    }
}
#[derive(Clone, Copy, PartialEq)]
enum Goal {
    Stop,
    StopRecovery,
    StopTangent,
    Height,
    Joint,
    LayoutRim,
}
impl Goal {
    fn stop_only(self) -> bool {
        matches!(self, Self::Stop | Self::StopRecovery | Self::StopTangent)
    }
    fn dim(self) -> usize {
        if matches!(self, Self::Joint | Self::LayoutRim) {
            4
        } else {
            2
        }
    }
    fn k(self) -> usize {
        if matches!(self, Self::Joint | Self::LayoutRim) {
            2
        } else {
            0
        }
    }
}
fn error(s: &str) -> super::Issue {
    issue("AIM_FAILED", s)
}
// Factor the spatial constraint Jacobian after column equilibration.
fn inverse(a: Mat, n: usize) -> Result<(Mat, f64)> {
    // The overwhelmingly common stop solve has just two coordinates. Keep
    // the same pivots and FP64 operation order as the coupled chief solve.
    match n {
        2 => equilibrated_inverse::<2>(a),
        4 => equilibrated_inverse::<4>(a),
        _ => Err(error("Invalid aim dimension")),
    }
}
fn equilibrated_inverse<const N: usize>(a: Mat) -> Result<(Mat, f64)> {
    let n = N;
    let mut scales = [0.; 4];
    let mut r = [[0.; 8]; 4];
    let mut norm = 0_f64;
    for j in 0..n {
        scales[j] = (0..n).map(|i| a[i][j].abs()).fold(0., f64::max);
        if !(scales[j] > 1e-15 && scales[j].is_finite()) {
            return Err(error("Singular aiming coordinates"));
        }
        for i in 0..n {
            r[i][j] = a[i][j] / scales[j]
        }
    }
    for i in 0..n {
        norm = norm.max(r[i][..n].iter().map(|t| t.abs()).sum());
        r[i][4 + i] = 1.
    }
    for i in 0..n {
        let j = (i..n)
            .max_by(|&k, &l| r[k][i].abs().total_cmp(&r[l][i].abs()))
            .unwrap();
        r.swap(i, j);
        let d = r[i][i];
        if d.abs() <= 1e-14 {
            return Err(error("Aiming constraints are dependent"));
        }
        for t in 0..8 {
            r[i][t] /= d
        }
        for k in 0..n {
            if k != i {
                let s = r[k][i];
                for t in 0..8 {
                    r[k][t] -= s * r[i][t]
                }
            }
        }
    }
    let mut b = [[0.; 4]; 4];
    let mut mag = 0_f64;
    for i in 0..n {
        mag = mag.max(r[i][4..].iter().map(|t| t.abs()).sum());
        for j in 0..n {
            b[i][j] = r[i][4 + j] / scales[i]
        }
    }
    let rc = 1. / (norm * mag);
    if rc <= 1e-12 || !rc.is_finite() {
        return Err(error("Ill-conditioned aim").at("rcond", rc));
    }
    Ok((b, rc))
}
pub struct Layout<'a, const N: usize> {
    pub(super) sys: &'a System,
    pub(super) x: &'a [D<N>],
    pub f: Vec<Frame<N>>,
    pub det: Frame<N>,
    pub plane: Frame<N>,
}
impl<'a, const N: usize> Layout<'a, N> {
    pub fn new(sys: &'a System, x: &'a [D<N>]) -> Self {
        let (f, det) = sys.frames(x);
        Self {
            sys,
            x,
            f,
            det,
            plane: sys.start.frame(x),
        }
    }
    pub fn ray(&self, h: [D<N>; 2], direction: V<N>) -> Result<Ray<N>> {
        let point = self.plane.world([h[0], h[1], D::default()]);
        match self.sys.field {
            Field::Object(k) => {
                let o = k.map(|i| self.x[i]);
                Ok(Ray {
                    o,
                    d: unit(sub(point, o))?,
                })
            }
            _ => Ok(Ray {
                o: point,
                d: direction,
            }),
        }
    }
    fn target(&self, xy: [D<N>; 2]) -> [D<N>; 2] {
        if let Some(s) = &self.sys.stop {
            std::array::from_fn(|i| self.x[s.center[i]] + xy[i])
        } else {
            xy
        }
    }
    fn residual(
        &self,
        g: Goal,
        h: [D<N>; 4],
        dir: V<N>,
        target: [D<N>; 2],
        tape: &mut Tape,
    ) -> Result<[D<N>; 4]> {
        let direction = if g.stop_only() {
            dir
        } else {
            let k = g.k();
            unit([h[k], h[k + 1], D::constant(1.)])?
        };
        let ray = self.ray(
            if g == Goal::Height {
                [D::default(); 2]
            } else {
                [h[0], h[1]]
            },
            direction,
        )?;
        let mut follow = |stop| -> Result<[D<N>; 2]> {
            let path = self.sys.follow(
                self.x, tape, &self.f, self.det, ray, true, false, stop, None,
            )?;
            if let Some(e) = path.singular {
                return Err(e);
            }
            path.xy.ok_or_else(|| error("No intercept while aiming"))
        };
        let mut c = [D::default(); 4];
        if g != Goal::Height {
            let s = self
                .sys
                .stop
                .as_ref()
                .ok_or_else(|| error("Missing stop"))?;
            let goal = match g {
                Goal::LayoutRim => TraceTarget::Face(0),
                Goal::StopRecovery => TraceTarget::StopBeyondClip(s.at),
                Goal::StopTangent => TraceTarget::StopTangent(s.at),
                _ => TraceTarget::Face(s.at),
            };
            let p = follow(Some(goal))?;
            for i in 0..2 {
                c[i] = p[i] - target[i]
            }
        }
        if !g.stop_only() {
            let Field::Image(keys, _) = self.sys.field else {
                return Err(error("Missing image height"));
            };
            let p = follow(None)?;
            for i in 0..2 {
                c[i + g.k()] = p[i] - self.x[keys[i]]
            }
        }
        Ok(c)
    }
    fn guess(&self, target: [D<N>; 2], d: V<N>, goal: Goal) -> [f64; 2] {
        let Some(s) = &self.sys.stop else {
            return [0.; 2];
        };
        let at = if goal == Goal::LayoutRim { 0 } else { s.at };
        let a = self
            .plane
            .local(self.f[at].world([target[0], target[1], D::default()]));
        let dir = match self.sys.field {
            Field::Object(k) => sub(a, self.plane.local(k.map(|i| self.x[i]))),
            _ => self.plane.dir_local(d),
        };
        if dir[2].x.abs() <= 1e-14 {
            return target.map(|a| a.x);
        }
        std::array::from_fn(|i| a[i].x - dir[i].x * a[2].x / dir[2].x)
    }
}

pub struct Solver<'a> {
    work: Option<Layout<'a, 4>>,
    scratch: Tape,
    prefix: Option<Prefix>,
    // Joint image-height and stop aiming already found a valid launch.
    // It is a fallback Newton seed, never a substitute for a pupil sample.
    joint_origin: Option<[f64; 2]>,
    pub report: Report,
    pub(super) continue_chief: bool,
    #[cfg(feature = "native-rayon")]
    pub(super) prediction: Option<[f64; 2]>,
    #[cfg(feature = "native-rayon")]
    pub(super) accepted_predictions: usize,
    #[cfg(feature = "native-rayon")]
    pub(super) device_tangents: usize,
}
impl<'a> Solver<'a> {
    pub fn new(sys: &'a System, x: &'a [D<4>]) -> Self {
        let work = (!x.is_empty()).then(|| Layout::new(sys, x));
        let prefix = work.as_ref().and_then(Prefix::new);
        Self {
            work,
            prefix,
            scratch: Tape::default(),
            joint_origin: None,
            report: Report::default(),
            continue_chief: false,
            #[cfg(feature = "native-rayon")]
            prediction: None,
            #[cfg(feature = "native-rayon")]
            accepted_predictions: 0,
            #[cfg(feature = "native-rayon")]
            device_tangents: 0,
        }
    }
    // Boundary searches, derivative blocks and ray chunks use independent tapes and
    // solver workspaces. Carry over only the numeric start for the same ray field.
    pub(super) fn fork<'b>(&self, sys: &'b System, x: &'b [D<4>]) -> Solver<'b> {
        let mut other = Solver::new(sys, x);
        other.joint_origin = self.joint_origin;
        other
    }
    fn iterate(
        &mut self,
        g: Goal,
        mut h: Four,
        dir: [f64; 3],
        target: [f64; 2],
        tape: &mut Tape,
    ) -> Result<Four> {
        let w = self
            .work
            .as_ref()
            .ok_or_else(|| error("Missing aiming layout"))?;
        let n = g.dim();
        // Discard intermediate traces unless an AD pass will replay them.
        self.scratch.value_only = tape.value_only;
        let mut evaluate = |h: Four, trial: bool| -> Result<([D<4>; 4], f64)> {
            self.scratch.records.clear();
            let fast = match (g, self.prefix.as_ref()) {
                (Goal::Stop, Some(p)) => {
                    p.residual(h, dir, target, &mut self.scratch, trial.then_some(w))
                }
                _ => prefix::Probe::Retry,
            };
            let z = match fast {
                prefix::Probe::Ready(z) => z,
                prefix::Probe::Miss => return Err(error("Trial misses the conic")),
                prefix::Probe::Retry => {
                    self.scratch.records.clear();
                    w.residual(
                        g,
                        std::array::from_fn(|i| D::seed(h[i], i)),
                        dir.map(D::constant),
                        target.map(D::constant),
                        &mut self.scratch,
                    )?
                }
            };
            let norm = z.iter().map(|a| a.x * a.x).sum::<f64>().sqrt();
            if !norm.is_finite() {
                return Err(error("Non-finite aim"));
            }
            Ok((z, norm))
        };
        // A straight line to an outer stop sample can miss a preceding
        // powered surface. Move only the Newton seed towards the geometric
        // centre. Never change the requested stop coordinate or the pupil.
        // A predictor has to solve the *original* stop equation within
        // a sub-nanometre trust radius before it can initialize Newton.
        // Only the converged host solution contributes its tape and count.
        #[cfg(feature = "native-rayon")]
        let predicted = self
            .prediction
            .take()
            .filter(|_| g == Goal::Stop)
            .and_then(|[x, y]| {
                let trial = [x, y, 0., 0.];
                let response = evaluate(trial, false).ok()?;
                (response.1 <= 2e-7).then_some((trial, response))
            });
        #[cfg(feature = "native-rayon")]
        let mut first = if let Some((trial, response)) = predicted {
            h = trial;
            Ok(response)
        } else {
            evaluate(h, false)
        };
        #[cfg(not(feature = "native-rayon"))]
        let mut first = evaluate(h, false);
        if first.is_err() && g != Goal::Height {
            let centre = w.guess(w.target([D::default(); 2]), dir.map(D::constant), g);
            for _ in 0..8 {
                let prev = h;
                for k in 0..2 {
                    h[k] = (h[k] + centre[k]) * 0.5;
                }
                if h == prev {
                    break;
                }
                self.report.reseeds += 1;
                first = evaluate(h, false);
                if first.is_ok() {
                    break;
                }
            }
        }
        let (mut y, mut norm) = first.map_err(|e| {
            error("Initial aim does not trace")
                .at("cause", json!(e))
                .at("initialGuessRetries", self.report.reseeds)
        })?;
        for it in 0..=24 {
            let (m, rc) = inverse(y.map(|d| d.d), n)
                .map_err(|e| e.at("iterations", it).at("residualMm", norm))?;
            if norm <= 2e-12 + 1e-13 * target[0].abs().max(target[1].abs()) {
                #[cfg(feature = "native-rayon")]
                if predicted.is_some() {
                    self.accepted_predictions += 1;
                }
                let r = &mut self.report;
                r.worst = if r.count == 0 { rc } else { r.worst.min(rc) };
                r.count += 1;
                r.iterations += it;
                r.max = r.max.max(norm);
                r.last_residual = norm;
                r.stop_recoveries +=
                    usize::from(matches!(g, Goal::StopRecovery | Goal::StopTangent));
                // Stop-only solves have two unknowns. Remember the auxiliary
                // equation in an unused slot for exact derivative replay.
                let mut record = h;
                if g == Goal::StopTangent {
                    record[2] = 1.;
                }
                tape.push(record);
                for &row in m.iter().take(n) {
                    tape.push(row)
                }
                if !tape.value_only {
                    tape.records.extend_from_slice(&self.scratch.records);
                }
                return Ok(h);
            }
            if it == 24 {
                break;
            }
            let delta = m.map(|a| (0..n).map(|j| a[j] * y[j].x).sum::<f64>());
            let mut alpha = 1.;
            let mut next = None;
            for _ in 0..15 {
                let t = std::array::from_fn(|i| h[i] - alpha * delta[i]);
                if let Ok((f, q)) = evaluate(t, true) {
                    if q < norm {
                        next = Some((t, f, q));
                        break;
                    }
                }
                alpha *= 0.5;
                self.report.reductions += 1;
            }
            if let Some(v) = next {
                (h, y, norm) = v
            } else {
                return Err(error("Aim stalled")
                    .at("residualMm", norm)
                    .at("iterations", it));
            }
        }
        Err(error("Aim iteration limit")
            .at("residualMm", norm)
            .at("iterations", 24))
    }
    // At grazing incidence the auxiliary map can fold even after
    // tangential continuation of the individual surfaces. Only continue
    // the *inverse stop map* outside a verified first-face obstruction.
    // An obstruction must already exist on the chief branch, and persist
    // outwards at the predicted launch. Never manufacture a clear ray.
    fn shadow_launch(
        &mut self,
        h: Four,
        dir: [f64; 3],
        center: [f64; 2],
        target: [f64; 2],
        tape: &mut Tape,
    ) -> Option<Four> {
        let sys = self.work.as_ref()?.sys;
        let stop = sys.stop.as_ref()?.at;
        // An explicit user intersection range is binding even after a
        // clip. Folded paths require their own physical branch test.
        if tape.boundary_probe
            || stop == 0
            || sys.faces[..=stop]
                .iter()
                .any(|s| !s.default_range || s.action == super::intersect::Action::Reflect)
        {
            return None;
        }
        for fraction in [0.75, 0.875, 0.625, 0.9375] {
            let p = std::array::from_fn(|i| center[i] + fraction * (target[i] - center[i]));
            let mut probe = Tape::default();
            // Temporary roots are not solves of the requested coordinate.
            let saved = self.report.clone();
            let anchor = self.iterate(Goal::StopTangent, h, dir, p, &mut probe);
            self.report = saved;
            let Ok(anchor) = anchor else { continue };
            let mut predicted = anchor;
            for i in 0..2 {
                let inv = probe.records[1 + i];
                predicted[i] += inv[0] * (target[0] - p[0]) + inv[1] * (target[1] - p[1]);
            }
            let w = self.work.as_ref()?;
            let ap = w.sys.faces.first()?.aperture.as_ref()?;
            let mut previous = w.x[ap.outer].x;
            let outward = [0., 0.5, 1.].iter().all(|&t| {
                let a = std::array::from_fn(|i| {
                    D::constant(anchor[i] + t * (predicted[i] - anchor[i]))
                });
                let Ok(ray) = w.ray(a, dir.map(D::constant)) else {
                    return false;
                };
                let Ok(path) = w.sys.follow(
                    w.x,
                    &mut Tape::values(),
                    &w.f,
                    w.det,
                    ray,
                    false,
                    false,
                    Some(TraceTarget::Face(0)),
                    None,
                ) else {
                    return false;
                };
                let Some([x, y]) = path.xy else { return false };
                let radius = (x.x - ap.center[0]).hypot(y.x - ap.center[1]);
                if path.singular.is_some() || !radius.is_finite() || radius <= previous + 1e-7 {
                    return false;
                }
                previous = radius;
                true
            });
            if outward {
                // Prefer an exact optical solution if this predictor gets
                // Newton past the fold. It can never bypass physical clipping.
                if let Ok(solution) = self.iterate(Goal::Stop, predicted, dir, target, tape) {
                    return Some(solution);
                }
                self.report.front_shadows += 1;
                // Only a blocked sample reaches this branch. It contributes
                // neither an intercept nor an intercept derivative. The
                // physical pass rechecks clipping, including during replay.
                tape.push([predicted[0], predicted[1], 2., 0.]);
                return Some(predicted);
            }
        }
        None
    }
    fn solve<const N: usize>(
        &mut self,
        g: Goal,
        l: &Layout<N>,
        dir: V<N>,
        target: [D<N>; 2],
        tape: &mut Tape,
    ) -> Result<[D<N>; 4]> {
        if !tape.replay {
            let mut h = [0.; 4];
            if g != Goal::Height {
                h[..2].copy_from_slice(&l.guess(target, dir, g))
            }
            if !g.stop_only() {
                h[g.k()] = dir[0].x / dir[2].x;
                h[g.k() + 1] = dir[1].x / dir[2].x
            }
            let xy = target.map(|a| a.x);
            #[cfg(feature = "native-rayon")]
            let requested = self.prediction.is_some();
            let first = self.iterate(g, h, values(dir), xy, tape);
            #[cfg(feature = "native-rayon")]
            let first = if requested && first.is_err() {
                self.iterate(g, h, values(dir), xy, tape)
            } else {
                first
            };
            let solved = match (first, g, self.joint_origin) {
                (Err(original), Goal::Stop, Some(origin)) if h[..2] != origin => {
                    // A straight projection can miss a powered surface at
                    // large fields. Retry the same target from the joint
                    // chief solution. Only a converged iterate writes the
                    // tape, so replay differentiates the actual target.
                    self.report.reseeds += 1;
                    h[..2].copy_from_slice(&origin);
                    self.iterate(g, h, values(dir), xy, tape)
                        .map_err(|_| original)
                }
                (result, _, _) => result,
            };
            let solved = solved.or_else(|original| {
                // A real stop point may lie in the shadow of an earlier
                // aperture. Only retry a non-central stop target, from the
                // chief branch, without ever moving that target. The extended
                // equation and its AD tape end at the stop. follow() on the
                // physical ray has no extension and checks every aperture.
                if g != Goal::Stop {
                    return Err(original);
                }
                let center = l.target([D::default(); 2]);
                if center.map(|a| a.x) == xy {
                    // Direct SLSQP can reach wide fields where even the first
                    // surface misses a straight seed. Predict the launch by
                    // continuing the chief in field slope from the axis. Keep
                    // all intermediate iterations off the derivative tape.
                    if self.continue_chief && matches!(l.sys.field, Field::Parallel(_)) {
                        let [x, y, z] = values(dir);
                        let mut prior = [0.; 4];
                        let mut last = [0.; 4];
                        let mut probe = Tape::default();
                        probe.value_only = true;
                        self.report.reseeds += 1;
                        for i in 0..32 {
                            let t = f64::from(i) / 32.;
                            let v = [x * t, y * t, z];
                            let norm = v.iter().map(|a| a * a).sum::<f64>().sqrt();
                            let seed = std::array::from_fn(|j| 2. * last[j] - prior[j]);
                            prior = last;
                            let Ok(next) = self.iterate(g, seed, v.map(|a| a / norm), xy, &mut probe)
                            else {
                                return Err(original);
                            };
                            last = next;
                        }
                        let seed = std::array::from_fn(|j| 2. * last[j] - prior[j]);
                        return self.iterate(g, seed, values(dir), xy, tape).map_err(|_| original);
                    }
                    return Err(original);
                }
                h[..2]
                    .copy_from_slice(&self.joint_origin.unwrap_or_else(|| l.guess(center, dir, g)));
                self.report.reseeds += 1;
                self.iterate(Goal::StopRecovery, h, values(dir), xy, tape)
                    .or_else(|_| self.iterate(Goal::StopTangent, h, values(dir), xy, tape))
                    .or_else(|_| {
                        self.shadow_launch(h, values(dir), center.map(|a| a.x), xy, tape)
                            .ok_or(original)
                    })
            })?;
            return Ok(solved.map(D::constant));
        }
        let mut h = tape.take()?.map(D::constant);
        if g == Goal::Stop && h[2].x == 2. {
            h[2] = D::default();
            return Ok(h);
        }
        let g = if g == Goal::Stop && h[2].x == 1. {
            h[2] = D::default();
            Goal::StopTangent
        } else {
            g
        };
        let mut m = [[0.; 4]; 4];
        for row in m.iter_mut().take(g.dim()) {
            *row = tape.take()?
        }
        let c = l.residual(g, h, dir, target, tape)?;
        for i in 0..g.dim() {
            for j in 0..N {
                h[i].d[j] = -(0..g.dim()).map(|k| m[i][k] * c[k].d[j]).sum::<f64>()
            }
        }
        Ok(h)
    }
    pub fn field<const N: usize>(&mut self, l: &Layout<N>, tape: &mut Tape) -> Result<V<N>> {
        match l.sys.field {
            Field::Object(_) => Ok([D::default(); 3]),
            Field::Parallel(k) => unit(k.map(|i| l.x[i])),
            Field::Image(_, s) => {
                let g = if l.sys.stop.is_some() {
                    Goal::Joint
                } else {
                    Goal::Height
                };
                let dir = unit([D::constant(s[0]), D::constant(s[1]), D::constant(1.)])?;
                let u = self
                    .solve(g, l, dir, l.target([D::default(); 2]), tape)
                    .map_err(|e| e.at("rayId", "chief"))?;
                if g == Goal::Joint {
                    self.joint_origin = Some([u[0].x, u[1].x]);
                }
                unit([u[g.k()], u[g.k() + 1], D::constant(1.)])
            }
        }
    }
    // Only the layout may request this separate ray. Neither the physical stop
    // nor a merit-function field is moved. Use a fresh value-only solve.
    pub(super) fn layout_rim(&mut self, l: &Layout<0>, target: [f64; 2]) -> Result<Ray<0>> {
        let Field::Image(_, slopes) = l.sys.field else {
            return Err(error("Missing image height"));
        };
        let seed = unit([slopes[0], slopes[1], 1.].map(D::constant))?;
        let h = self.solve(
            Goal::LayoutRim,
            l,
            seed,
            target.map(D::constant),
            &mut Tape::values(),
        )?;
        l.ray([h[0], h[1]], unit([h[2], h[3], D::constant(1.)])?)
    }
    pub fn launch<const N: usize>(
        &mut self,
        l: &Layout<N>,
        dir: V<N>,
        xy: [D<N>; 2],
        tape: &mut Tape,
    ) -> Result<Ray<N>> {
        let h = if let Some(s) = &l.sys.stop {
            let z = self
                .solve(Goal::Stop, l, dir, l.target(xy), tape)
                .map_err(|e| e.at("surfaceId", l.sys.faces[s.at].shape.id.as_str()))?;
            [z[0], z[1]]
        } else {
            xy
        };
        l.ray(h, dir)
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        execute,
        shape::tests::{call, check_gradients, close},
        train::tests::e1,
    };
    use super::*;
    fn aimed() -> Value {
        let mut v = e1();
        v["pupilRule"]["domain"] = json!("stop");
        v["pupilRule"]["rings"] = json!(1);
        v["pupilRule"]["spokes"] = json!(6);
        v["stopSurfaceId"] = json!("S2");
        v["surfaces"][0]["pose"] = json!({"anglesRad":[0.02,-0.03,0.01],"originMm":[0.3,0.1,0]});
        v["surfaces"].as_array_mut().unwrap().push(Value::Null);
        v["surfaces"][1] = json!({"surfaceId":"S2","shape":{"version":1,"kind":"graph","base":{"kind":"plane"}},
            "pose":{"originMm":[0,0,12],"anglesRad":[0.01,0.03,0.]}, "aperture":{"centerMm":[0.1,-0.1],"outerRadiusMm":4.1}});
        v["detectorPose"] = json!({"anglesRad":[0.01,-0.02,0]});
        v["traceRayIds"] = json!([0]);
        v
    }
    #[test]
    fn reject_only_a_certified_backtrack_outside_the_vertex_sheet() {
        let mut v = aimed();
        v["surfaces"][0]["pose"] = json!({});
        v["surfaces"][0]["shape"] =
            json!({"version":1,"kind":"graph","base":{"kind":"conic","c":0.1,"k":0.}});
        v["surfaces"][1]["pose"] = json!({"originMm":[0.,0.,12.]});
        let mut book = Book::default();
        let sys = System::read(&mut book, &v).unwrap();
        let work = book.values::<4>();
        let l = Layout::new(&sys, &work);
        let p = Prefix::new(&l).unwrap();
        let d = values(unit([0., 0.03, 1.].map(D::<4>::constant)).unwrap());
        let h = [12., 0., 0., 0.];
        let mut tape = Tape::values();
        assert!(matches!(
            p.residual(h, d, [0.; 2], &mut tape, Some(&l)),
            prefix::Probe::Miss
        ));
        assert!(matches!(
            p.residual(h, d, [0.; 2], &mut tape, None),
            prefix::Probe::Retry
        ));
        let err = l.residual(
            Goal::Stop,
            h.map(D::constant),
            d.map(D::constant),
            [D::default(); 2],
            &mut tape,
        );
        assert_eq!(err.err().unwrap().code, "NO_HIT");
        assert!(matches!(
            p.residual([0.; 4], d, [0.; 2], &mut tape, Some(&l)),
            prefix::Probe::Ready(_)
        ));
    }
    #[test]
    fn two_coordinate_solver_preserves_launch_and_every_recorded_partial() {
        let mut v = aimed();
        v["surfaces"][0]["pose"] = json!({});
        v["surfaces"][0]["shape"]["deformations"] = json!([]);
        v["surfaces"][1]["pose"] = json!({"originMm":[0.,0.,12.]});
        v["field"] = json!({"kind":"imageHeight","xyMm":[1.1,-2.5]});
        let mut b = Book::default();
        let sys = System::read(&mut b, &v).unwrap();
        let x = b.values::<0>();
        let work = b.values::<4>();
        let l = Layout::new(&sys, &x);
        let mut fast = Solver::new(&sys, &work);
        assert!(fast.prefix.is_some());
        let mut general = Solver::new(&sys, &work);
        general.prefix = None;
        let mut a = Tape::default();
        let mut b = Tape::default();
        let df = fast.field(&l, &mut a).unwrap();
        let dg = general.field(&l, &mut b).unwrap();
        for i in 0..35 {
            let t = 0.31 * (i as f64);
            let u = [3.9 * t.cos(), 3.9 * t.sin()].map(D::constant);
            let rf = fast.launch(&l, df, u, &mut a).unwrap();
            let rg = general.launch(&l, dg, u, &mut b).unwrap();
            assert_eq!(values(rf.o), values(rg.o));
        }
        assert_eq!(fast.report.meta(), general.report.meta());
        assert_eq!(a.records, b.records);
    }
    #[test]
    fn coupled_chief_and_stop() {
        let mut v = aimed();
        v["field"] = json!({"kind":"imageHeight","xyMm":[1.,-1.5]});
        v["returnRays"] = json!(true);
        let a = call(&v);
        assert_eq!(a["aiming"]["solves"], 8);
        close(&a["chief"]["xyMm"][0], 1., 1e-10);
        close(&a["chief"]["xyMm"][1], -1.5, 1e-10);
        for r in a["rays"].as_array().unwrap() {
            for i in 0..2 {
                close(
                    &r["events"][1]["local"]["pointMm"][i],
                    r["uv"][i].as_f64().unwrap() * 4. + [0.1, -0.1][i],
                    1e-10,
                )
            }
        }
        v["returnRays"] = json!(false);
        check_gradients(
            &mut v,
            vec![
                "field.image.x",
                "S1.base.c",
                "S1.origin.y",
                "S1.rotation.x",
                "S2.origin.z",
                "pupil.stop.x",
                "pupil.radius",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
            vec![1., 0.01, 0.1, 0.01, 1., 0.1, 1.],
            &[
                "fieldDirection.x",
                "ray.0.x",
                "ray.0.opticalPath",
                "spotRmsUm",
            ],
        );
        v["pupilRule"]["domain"] = json!("entrance");
        v.as_object_mut().unwrap().remove("stopSurfaceId");
        check_gradients(
            &mut v,
            vec!["field.image.y".into(), "S1.origin.x".into()],
            vec![1., 0.01],
            &["spotRmsUm", "fieldDirection.y"],
        );
    }
    #[test]
    fn reseed_without_truncating_outer_ring() {
        let mut v = aimed();
        v["surfaces"][0]["shape"] =
            json!({"version":1,"kind":"graph","base":{"kind":"conic","c":-1./3.,"k":0.}});
        v["surfaces"][0].as_object_mut().unwrap().remove("pose");
        v["pupilRule"]["rings"] = json!(3);
        v["pupilRule"]["spokes"] = json!(16);
        v["returnRays"] = json!(true);
        v["gradient"] = json!({"mode":"valueOnly"});
        let a = call(&v);
        assert!(a["aiming"]["initialGuessRetries"].as_u64().unwrap() > 0);
        assert_eq!(a["passed"], 48);
        for r in a["rays"].as_array().unwrap() {
            for i in 0..2 {
                close(
                    &r["events"][1]["local"]["pointMm"][i],
                    r["uv"][i].as_f64().unwrap() * 4. + [0.1, -0.1][i],
                    1e-10,
                );
            }
        }
        check_gradients(
            &mut v,
            vec!["S1.base.c".into(), "pupil.radius".into()],
            vec![0.01, 1.],
            &["spotRmsUm", "ray.0.x"],
        );
    }
    #[test]
    fn a_joint_solution_seeds_stop_samples_when_straight_projection_misses() {
        // One plane refraction, a small spherical witness surface and a
        // stop at z=20. The straight slope 0.6 projects past the sphere.
        // Snell's law gives the exact slope in the second medium.
        let slope = 0.6_f64;
        let refracted = slope / (2.25 + 1.25 * slope * slope).sqrt();
        let plane = json!({"version":1,"kind":"graph","base":{"kind":"plane"}});
        let mut v = e1();
        v["surfaces"] = json!([
            {"surfaceId":"S1","shape":plane,"interaction":"refract","nOut":1.5},
            {"surfaceId":"witness","pose":{"originMm":[0,0,19]},
             "shape":{"version":1,"kind":"graph","base":{"kind":"conic","c":0.5,"k":0}}},
            {"surfaceId":"stop","shape":plane,"pose":{"originMm":[0,0,20]},
             "aperture":{"outerRadiusMm":0.5}}
        ]);
        v["field"] = json!({"kind":"imageHeight","xyMm":[0.,40. * refracted]});
        v["stopSurfaceId"] = json!("stop");
        v["pupilRadiusMm"] = json!(0.4);
        v["pupilRule"]["domain"] = json!("stop");
        v["pupilRule"]["rings"] = json!(1);
        v["pupilRule"]["spokes"] = json!(6);
        v["gradient"] = json!({"mode":"valueOnly"});
        v["returnRays"] = json!(true);
        let a = call(&v);
        assert_eq!(a["passed"], 6);
        assert!(a["aiming"]["initialGuessRetries"].as_u64().unwrap() >= 7);
        close(&a["chief"]["xyMm"][1], 40. * refracted, 1e-10);
        close(
            &a["chief"]["events"][0]["launchMm"][1],
            -10. * slope - 20. * refracted,
            1e-10,
        );
        for ray in a["rays"].as_array().unwrap() {
            for i in 0..2 {
                close(
                    &ray["events"][2]["local"]["pointMm"][i],
                    0.4 * ray["uv"][i].as_f64().unwrap(),
                    1e-10,
                );
            }
        }
        v["returnRays"] = json!(false);
        check_gradients(
            &mut v,
            vec![
                "field.image.y".into(),
                "S1.nOut".into(),
                "pupil.radius".into(),
            ],
            vec![1., 1., 0.4],
            &["fieldDirection.y", "chief.y", "spotRmsUm"],
        );
        // The scan and its derivative re-traces must receive the same
        // physical seed. Clipping the pupil changes the exact area ratio.
        v["surfaces"][2]["aperture"]["outerRadiusMm"] = json!(0.31);
        v["pupilRule"]["boundary"] = json!("transmitted");
        v["pupilRule"]["rings"] = json!(4);
        v["pupilRule"]["spokes"] = json!(16);
        v["gradient"] =
            json!({"mode":"adRequired","variables":["stop.outerRadius","pupil.radius"]});
        let b = call(&v);
        close(&b["throughput"], (0.31_f64 / 0.4).powi(2), 1e-10);
        let row = b["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == "throughput")
            .unwrap();
        close(&row["derivatives"][0], 2. * 0.31 / 0.4_f64.powi(2), 1e-9);
        close(
            &row["derivatives"][1],
            -2. * 0.31_f64.powi(2) / 0.4_f64.powi(3),
            1e-9,
        );
    }
    fn shadow_case() -> Value {
        // At r=1.8 the second sag is -0.81 and the 0.45 gap is
        // negative on the extended surfaces. The first clear radius
        // is only 1. The physical part cannot reach that crossing.
        let mut v = e1();
        let plane = json!({"version":1,"kind":"graph","base":{"kind":"plane"}});
        v["surfaces"] = json!([
          {"surfaceId":"mask","shape":plane,"interaction":"pass",
           "aperture":{"outerRadiusMm":1.0},"gapMm":0.45},
          {"surfaceId":"curve","shape":{"version":1,"kind":"graph","base":{"kind":"conic","c":-0.5,"k":-1}},
           "interaction":"pass","gapMm":3.55},
          {"surfaceId":"iris","shape":plane,"interaction":"pass","aperture":{"outerRadiusMm":2.0},"gapMm":10.0}
        ]);
        v.as_object_mut().unwrap().remove("detectorZMm");
        v["detectorPose"] = json!({"originMm":[0,0,0]});
        v["pupilRule"]["domain"] = json!("stop");
        v["stopSurfaceId"] = json!("iris");
        v["pupilRadiusMm"] = json!(2);
        v["returnRays"] = json!(true);
        v["gradient"] = json!({"mode":"valueOnly"});
        v["traceRayIds"] = json!([0]);
        v
    }
    #[test]
    fn stop_shadow_reaches_the_requested_coordinate_but_is_never_a_clear_ray() {
        let mut v = shadow_case();
        v["op"] = json!("traceLayout");
        v["layoutFields"] = json!([{"kind":"parallel","direction":[0,0,1]}]);
        v["layoutPoints"] = json!([[0, 0], [0.2, 0], [0, -0.9], [0.9, 0]]);
        v["layoutFaces"] = json!([]);
        let a = call(&v);
        assert_eq!(a["diagnostics"], json!([]));
        assert_eq!(a["blocked"], 2);
        assert_eq!(a["rays"].as_array().unwrap().len(), 2);
        close(&a["rays"][1]["points"][3][0], 0.4, 1e-12);
        for i in 0..2 {
            let r = &a["blockedRays"][i];
            assert_eq!(r["blockedAt"], "mask");
            assert_eq!(r["recoveredAim"], true);
            close(
                &r["launchMm"][1 - i],
                if i == 0 { -1.8 } else { 1.8 },
                1e-12,
            );
            close(&r["stopResidualMm"], 0., 1e-12);
        }
        // A user range stays binding. A downstream obstruction, a
        // grazing first contact or an unphysical gap in the clear pupil
        // cannot turn a failed aim into a clip.
        for radius in [1.0, 1.8, 3.0] {
            let mut w = v.clone();
            w["surfaces"][0]["aperture"]["outerRadiusMm"] = json!(radius);
            if radius == 1.0 {
                w["surfaces"][1]["range"] = json!([0, 100000]);
            }
            let a = call(&w);
            assert_eq!(a["blocked"], 0);
            assert_eq!(a["diagnostics"].as_array().unwrap().len(), 2);
            assert_eq!(a["diagnostics"][0]["issue"]["code"], "AIM_FAILED");
        }
    }
    #[test]
    fn stop_shadow_respects_weights_and_gradient_replay() {
        let mut v = shadow_case();
        let a = call(&v);
        assert_eq!(a["passed"], 16);
        assert_eq!(a["blocked"], 32);
        assert_eq!(a["failed"], 0);
        assert_eq!(a["aiming"]["recoveredStopAims"], 32);
        for r in a["rays"].as_array().unwrap().iter().skip(16) {
            assert_eq!(r["blockedAt"], "mask");
            assert!(r["xyMm"].is_null());
            assert_eq!(r["events"].as_array().unwrap().len(), 1);
        }
        check_gradients(
            &mut v,
            vec!["pupil.radius".into()],
            vec![1.],
            &["spotRmsUm", "ray.0.x"],
        );
    }
    #[test]
    fn finite_object_and_stop_failures() {
        let mut v = aimed();
        v["field"] = json!({"kind":"object","objectMm":[3.,-1.,-100.]});
        check_gradients(
            &mut v,
            vec![
                "field.object.x".into(),
                "S1.rotation.y".into(),
                "S1.nOut".into(),
            ],
            vec![1., 0.01, 0.1],
            &["ray.0.y", "ray.0.outgoing.x", "spotRmsUm"],
        );
        v["stopSurfaceId"] = json!("other");
        assert_eq!(execute(&v)["error"]["code"], "INVALID_SAMPLING");
        v["stopSurfaceId"] = json!("S2");
        v["surfaces"][1]["pose"]["originMm"][2] = json!(-20);
        assert_eq!(execute(&v)["error"]["code"], "AIM_FAILED");
    }
}
