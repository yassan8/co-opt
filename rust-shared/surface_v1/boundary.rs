//! Clip each radial line in the requested area measure against the actual
//! sequential apertures. No paraxial pupil estimate or lens-specific cutoff.
//! Only an aperture can block a probe: tracing / aiming errors propagate.
//! The finite scan and azimuth spacing must be refined to check convergence.
use super::{
    aim::{Layout, Solver},
    design::Tape,
    forward::{Dual as D, V},
    intersect::Ray,
    issue,
    shape::{Base, Component},
    spatial::I,
    train::{Face, Field, Placement, System},
    Result,
};
use std::f64::consts::TAU;

mod azimuth;
mod reflection;
pub(super) use azimuth::Cut;
use azimuth::Partition;
pub(super) use reflection::Reflection;

const MAX_POINTS: usize = 65_536;
const MAX_PROBES: usize = 1_200_000;
const EPS: f64 = 2e-13;
type XY = [f64; 2];

fn unresolved(msg: &str) -> super::Issue {
    issue("UNRESOLVED_PUPIL", msg)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Rim {
    pub face: usize,
    pub inner: bool,
}
impl Rim {
    pub fn key(&self, sys: &System) -> usize {
        let a = sys.faces[self.face].aperture.as_ref().unwrap();
        if self.inner {
            a.inner
        } else {
            a.outer
        }
    }
    fn margin<const N: usize>(&self, p: &Probe, s: &System, x: &[D<N>]) -> f64 {
        let [a, b] = p.xy[self.face];
        let d = x[self.key(s)].x - a.hypot(b);
        if self.inner {
            -d
        } else {
            d
        }
    }
}
#[derive(Clone, Copy, Debug)]
pub(super) struct End {
    pub rho: f64,
    pub rim: Option<Rim>,
}
pub(super) type Span = [End; 2];
pub(super) struct Scan {
    pub partition: Option<Partition>,
    pub mirror: Option<Reflection>,
    pub lines: Vec<Vec<Span>>,
    pub nominal: Vec<[Option<Rim>; 2]>,
    pub probes: usize,
    pub outside_extensions: usize,
    pub coincident: bool,
    pub symmetric: bool,
}

// xy is indexed by actual face number. Stop at the first obstruction. When
// refining a previously bracketed edge, trace only as far as that interface.
#[derive(Clone)]
pub(super) struct Probe {
    end: End,
    xy: Vec<XY>,
    blocked: Option<Rim>,
    last: usize,
    skip: usize,
    matched_stop: Option<usize>,
    contact: Option<Rim>,
    tied: bool,
    outside_extension: bool,
}
// At every real point of a pure conic graph, z has the sign of c.
// Project the ray to z=0. If it is outside the circular opening there
// and moves strictly farther from its centre on the sag side, it cannot
// meet the clear face. No extrapolated intercept contributes to a spot.
// The inexpensive test rejects typical interior rays. For a possible
// miss, use outward-rounded intervals for both radius and radial slope.
pub(super) fn outside_on_sag_side<const N: usize>(f: &Face, ray: Ray<N>, x: &[D<N>]) -> Option<XY> {
    let (Base::Conic { c, k }, Some(ap)) = (&f.shape.base, &f.aperture) else {
        return None;
    };
    let dz = ray.d[2].x;
    let c = x[*c].x;
    if !f.default_range || !f.shape.comps.is_empty() || dz <= 1e-8 || c == 0. {
        return None;
    }
    let r = x[ap.outer].x;
    let t = -ray.o[2].x / dz;
    let p = [0, 1].map(|j| ray.o[j].x + t * ray.d[j].x);
    let [u, v] = [0, 1].map(|j| p[j] - ap.center[j]);
    if u * u + v * v <= r * r || t < 0. || t > f.range.hi {
        return None;
    }
    let far = r + ap.center[0].hypot(ap.center[1]);
    if !(1. - (1. + x[*k].x) * (far * c).powi(2) > 1e-10) {
        return None;
    }
    let ti = I::point(-ray.o[2].x) * I::point(dz).inv();
    let [a, b] =
        [0, 1].map(|j| I::point(ray.o[j].x) + ti * I::point(ray.d[j].x) - I::point(ap.center[j]));
    let slope = a * I::point(ray.d[0].x) + b * I::point(ray.d[1].x);
    let guard = 32. * f.range.tol(t);
    if !(if c > 0. {
        slope.0 > guard
    } else {
        slope.1 < -guard
    }) {
        return None;
    }
    let lower = |z: I| {
        if z.zero() {
            0.
        } else {
            z.0.abs().min(z.1.abs())
        }
    };
    (lower(a).hypot(lower(b)) > r + guard).then_some(p)
}

// Adjacent sag graphs can cross *outside* the clear glass. On a forward
// NO_HIT, return an exterior point for bracketing or a stop solve.
// It is never a transmitted event or a segment of the optical path.
// For a pure conic, |dz/dr| = |c|r / sqrt(1-(1+k)c²r²) increases with r.
// If the axial ray speed exceeds that bound times the transverse speed
// over the convex hull of this point and the entire aperture, the signed
// height is strictly monotone there: a second, in-aperture hit is impossible.
pub(super) fn exterior_conic<const N: usize>(
    f: &Face,
    ray: Ray<N>,
    x: &[D<N>],
    tape: &mut Tape,
) -> Option<super::intersect::Event<N>> {
    let (Base::Conic { c, k }, Some(ap)) = (&f.shape.base, &f.aperture) else {
        return None;
    };
    if !f.shape.comps.is_empty() || f.range.lo != 0. {
        return None;
    }
    let outer = x[ap.outer].x;
    let mut back = f.range;
    back.lo = -outer;
    back.hi = 0.;
    let hit = f.shape.intersect(ray, back, x, tape).ok()?;
    let xy = [hit.p[0].x, hit.p[1].x];
    let beyond = (xy[0] - ap.center[0]).hypot(xy[1] - ap.center[1]) - outer;
    let max_r = xy[0]
        .hypot(xy[1])
        .max(ap.center[0].hypot(ap.center[1]) + outer);
    let cr = x[*c].x.abs() * max_r;
    let disc = 1. - (1. + x[*k].x) * cr * cr;
    let tol = 64. * back.tol(hit.t.x);
    if !(disc > 1e-10 && beyond > tol && hit.t.x < -tol) {
        return None;
    }
    let transverse = ray.d[0].x.hypot(ray.d[1].x);
    let margin = ray.d[2].x.abs() - cr / disc.sqrt() * transverse;
    if !(margin > 1e-8 && beyond * margin > tol * transverse) {
        return None;
    }
    Some(hit)
}

impl Probe {
    pub(super) fn outside_conic<const N: usize>(
        &mut self,
        i: usize,
        f: &Face,
        ray: Ray<N>,
        x: &[D<N>],
    ) -> bool {
        if i < self.skip && i != self.last {
            return false;
        }
        if let Some(xy) = outside_on_sag_side(f, ray, x) {
            self.outside_extension = true;
            return self.visit(i, f, xy, x);
        }
        let Some(hit) = exterior_conic(f, ray, x, &mut Tape::values()) else {
            return false;
        };
        self.outside_extension = true;
        self.visit(i, f, [hit.p[0].x, hit.p[1].x], x)
    }

    pub(super) fn visit<const N: usize>(&mut self, i: usize, f: &Face, xy: XY, x: &[D<N>]) -> bool {
        if let Some(ap) = &f.aperture {
            let p = [xy[0] - ap.center[0], xy[1] - ap.center[1]];
            self.xy.push(p);
            let r = p[0].hypot(p[1]);
            let (inner, outer) = (x[ap.inner].x, x[ap.outer].x);
            let edge = Rim {
                face: i,
                inner: inner > 0. && r - inner < outer - r,
            };
            let clear = if edge.inner { r - inner } else { outer - r };
            // The tolerance here covers the stop solver residual at a nominal
            // edge. The actual root is always refined using the signed gap.
            let tol = 4e-12 + 3e-13 * r;
            if i >= self.skip {
                if clear.abs() <= tol {
                    if self.matched_stop != Some(i) || edge.inner {
                        self.tied |= self.contact.is_some();
                        self.contact = Some(edge);
                    }
                } else if clear < 0. {
                    self.blocked = Some(edge);
                    return true;
                }
            }
        } else {
            self.xy.push(xy);
        }
        i == self.last
    }
}
fn coaxial<const N: usize>(sys: &System, x: &[D<N>], dir: V<N>) -> bool {
    let centered = |s: &Placement| {
        [s.origin[0], s.origin[1], s.angles[0], s.angles[1]]
            .into_iter()
            .all(|k| x[k].x == 0.)
    };
    let on_axis = match sys.field {
        Field::Object(p) => x[p[0]].x == 0. && x[p[1]].x == 0.,
        _ => dir[0].x == 0. && dir[1].x == 0.,
    };
    on_axis
        && centered(&sys.start)
        && sys
            .stop
            .as_ref()
            .is_none_or(|s| s.center.iter().all(|&k| x[k].x == 0.))
        && sys.faces.iter().all(|f| {
            centered(&f.pose)
                && matches!(f.shape.base, Base::Conic { .. } | Base::Plane)
                && f.shape
                    .comps
                    .iter()
                    .all(|c| matches!(c, Component::Radial(_)))
                && f.aperture.as_ref().is_none_or(|a| a.center == [0.; 2])
        })
}

struct Search<'a, 'b, const N: usize> {
    sys: &'a System,
    x: &'a [D<N>],
    layout: &'b Layout<'a, N>,
    dir: V<N>,
    unit: XY,
    solver: Solver<'a>,
    scratch: Tape,
    last: usize,
    probes: usize,
    outside_extensions: usize,
    coincident: bool,
}
impl<const N: usize> Search<'_, '_, N> {
    fn probe(
        &mut self,
        end: End,
        last: usize,
        skip: usize,
        matched_stop: Option<usize>,
    ) -> Result<Probe> {
        self.probes += 1;
        if self.probes > MAX_PROBES {
            return Err(unresolved("Boundary probe budget exceeded"));
        }
        let mut p = Probe {
            end,
            xy: Vec::with_capacity(last + 1),
            blocked: None,
            last,
            skip,
            matched_stop,
            contact: None,
            tied: false,
            outside_extension: false,
        };
        self.scratch.records.clear();
        let xy = self.unit.map(|u| self.x[self.sys.radius] * (u * end.rho));
        let ray = self
            .solver
            .launch(self.layout, self.dir, xy, &mut self.scratch)?;
        self.sys.follow(
            self.x,
            &mut self.scratch,
            &self.layout.f,
            self.layout.det,
            ray,
            true,
            false,
            None,
            Some(&mut p),
        )?;
        self.outside_extensions += usize::from(p.outside_extension);
        if p.blocked.is_none() && p.contact.is_some() && (end.rim.is_some() || p.tied) {
            self.coincident = true;
        }
        Ok(p)
    }
    fn point(&mut self, rho: f64) -> Result<Probe> {
        self.probe(End { rho, rim: None }, self.last, 0, None)
    }
    fn root(&mut self, edge: Rim, out: &Probe, inside: &Probe) -> Result<f64> {
        let (mut a, mut b) = (out.end.rho, inside.end.rho);
        let (mut fa, mut fb) = (
            edge.margin(out, self.sys, self.x),
            edge.margin(inside, self.sys, self.x),
        );
        if fb <= 0. || (inside.contact == Some(edge) && fb < 5e-12) {
            return Ok(b);
        }
        if fa >= 0. {
            return Err(unresolved("Invalid clipping bracket"));
        }
        for j in 0..72 {
            if (b - a).abs() <= EPS {
                return Ok((a + b) * 0.5);
            }
            // Safeguarded interpolation on the distance in the aperture plane.
            let f = fa / (fa - fb);
            let t = if j % 4 == 3 || !(0.0..1.).contains(&f) {
                0.5
            } else {
                f
            };
            let rho = a + (b - a) * t;
            let p = self.probe(End { rho, rim: None }, edge.face, edge.face + 1, None)?;
            let m = edge.margin(&p, self.sys, self.x);
            if m == 0.
                || m.abs() <= 1e-14 * (1. + self.x[edge.key(self.sys)].x)
                    && m.abs() * (b - a).abs() <= EPS * (fb - fa)
            {
                return Ok(rho);
            }
            if m < 0. {
                a = rho;
                fa = m;
            } else {
                b = rho;
                fb = m;
            }
        }
        Err(unresolved("Could not refine aperture intersection"))
    }

    // An interior obscuration or a small decentered opening can have both
    // endpoints on the same side. Test the closest point of the footprint
    // chord with a real ray. Curved footprints still need scan refinement.
    fn interior(&mut self, a: &Probe, b: &Probe) -> Result<Option<Probe>> {
        for i in 0..a.xy.len().min(b.xy.len()) {
            let Some(ap) = &self.sys.faces[i].aperture else {
                continue;
            };
            let outer = Some(Rim {
                face: i,
                inner: false,
            });
            let r = if a.blocked == outer && b.blocked == outer {
                self.x[ap.outer].x
            } else if self.x[ap.inner].x > 0.
                && ![a, b].iter().any(|p| {
                    p.blocked
                        == Some(Rim {
                            face: i,
                            inner: true,
                        })
                })
            {
                self.x[ap.inner].x
            } else {
                continue;
            };
            let [x, y] = a.xy[i];
            let (u, v) = (b.xy[i][0] - x, b.xy[i][1] - y);
            let t = -(x * u + y * v) / (u * u + v * v);
            if !(1e-9..1. - 1e-9).contains(&t) || (x + u * t).hypot(y + v * t) > r + 1e-12 {
                continue;
            }
            let mid = self.point(a.end.rho + (b.end.rho - a.end.rho) * t)?;
            if mid.contact.is_some() {
                self.coincident = true;
            }
            if mid.blocked != a.blocked && mid.blocked != b.blocked {
                return Ok(Some(mid));
            }
        }
        Ok(None)
    }
    fn cell(&mut self, a: &Probe, b: &Probe, spans: &mut Vec<Span>, depth: usize) -> Result<()> {
        if b.end.rho - a.end.rho <= EPS {
            return Ok(());
        }
        if depth > 48 {
            return Err(unresolved(
                "Complex aperture intersection. Increase radialScan",
            ));
        }
        if let Some(mid) = self.interior(a, b)? {
            self.cell(a, &mid, spans, depth + 1)?;
            return self.cell(&mid, b, spans, depth + 1);
        }
        if a.blocked == b.blocked {
            if a.blocked.is_none() {
                if let Some(prev) = spans.last_mut() {
                    if (prev[1].rho - a.end.rho).abs() <= EPS {
                        if prev[1].rim.is_some() || a.end.rim.is_some() {
                            self.coincident = true;
                        }
                        prev[1] = b.end;
                        return Ok(());
                    }
                }
                spans.push([a.end, b.end]);
            }
            return Ok(());
        }
        // Clip the earliest limiting interface first. The remaining segment
        // may itself be blocked by another surface or the opposite annular rim.
        let e = [a.blocked, b.blocked]
            .into_iter()
            .flatten()
            .min_by_key(|r| r.face)
            .unwrap();
        let left = a.blocked == Some(e);
        let (out, inside) = if left { (a, b) } else { (b, a) };
        let rho = self.root(e, out, inside)?;
        let end = End { rho, rim: Some(e) };
        if (rho - inside.end.rho).abs() <= EPS {
            if inside.end.rim.is_some_and(|r| r != e) {
                self.coincident = true;
            }
            return Ok(());
        }
        let cut = self.probe(end, self.last, e.face + 1, None)?;
        if left {
            self.cell(&cut, b, spans, depth + 1)
        } else {
            self.cell(a, &cut, spans, depth + 1)
        }
    }
    fn intervals(&mut self, center: Option<&Probe>) -> Result<(Vec<Span>, [Option<Rim>; 2])> {
        let mut spans = vec![];
        let lo = self.x[self.sys.inner].x;
        let m = self.sys.rule.radial_scan;
        let mut p = match center {
            Some(q) => q.clone(),
            None => self.point(lo)?,
        };
        let first = p.blocked.is_none().then_some(p.contact).flatten();
        for j in 1..=m {
            let mut q = self.point(if j == m {
                1.
            } else {
                lo + (1. - lo) * (j as f64 / m as f64)
            })?;
            // Retain an edge which happens to land on an initial grid point.
            if q.blocked.is_none() && j < m {
                q.end.rim = q.contact;
            }
            self.cell(&p, &q, &mut spans, 0)?;
            p = q;
        }
        let last = p.blocked.is_none().then_some(p.contact).flatten();
        Ok((spans, [first, last]))
    }
}
pub(super) fn residual<const N: usize>(
    sys: &System,
    x: &[D<N>],
    layout: &Layout<N>,
    dir: V<N>,
    aim: &mut Solver,
    tape: &mut Tape,
    edge: Rim,
    unit: [D<N>; 2],
    rho: D<N>,
) -> Result<D<N>> {
    let ray = aim.launch(layout, dir, unit.map(|u| u * rho * x[sys.radius]), tape)?;
    let p = sys.follow(
        x,
        tape,
        &layout.f,
        layout.det,
        ray,
        true,
        false,
        Some(super::train::TraceTarget::Face(edge.face)),
        None,
    )?;
    if let Some(err) = p.singular {
        return Err(err);
    }
    let [a, b] =
        p.xy.ok_or_else(|| issue("UNRESOLVED_PUPIL", "No hit on limiting face"))?;
    let c = sys.faces[edge.face].aperture.as_ref().unwrap().center;
    Ok((a - c[0]).sq() + (b - c[1]).sq() - x[edge.key(sys)].sq())
}

// Differentiate the aperture equation in normalized polar coordinates.
// Slots 0,1 are the independent radius and angle, even for stop aiming.
// Leave the tape ready to reuse the same physical intercepts for design AD.
pub(super) fn polar(
    sys: &System,
    x: &[D<4>],
    layout: &Layout<4>,
    dir: V<4>,
    aim: &mut Solver,
    t: &mut Tape,
    rim: Rim,
    unit: XY,
    rho: f64,
) -> Result<D<4>> {
    t.records.clear();
    t.replay = false;
    let u = [
        D {
            x: unit[0],
            d: [0., -unit[1], 0., 0.],
        },
        D {
            x: unit[1],
            d: [0., unit[0], 0., 0.],
        },
    ];
    let mut eval = |t: &mut Tape| residual(sys, x, layout, dir, aim, t, rim, u, D::seed(rho, 0));
    let mut g = eval(t)?;
    if sys.stop.is_some() {
        // The aiming equations are differentiated only in replay mode.
        t.rewind();
        g = eval(t)?;
    }
    Ok(g)
}

// Both a moving intersection and its design derivative use the same two
// partials. A grazing contact cannot define a differentiable sector end.
pub(super) fn determinant(a: D<4>, b: D<4>) -> Result<f64> {
    let det = a.d[0] * b.d[1] - a.d[1] * b.d[0];
    let scale = a.d[0].hypot(a.d[1]) * b.d[0].hypot(b.d[1]);
    if !det.is_finite() || det.abs() <= 1e-11 * scale {
        return Err(issue("NONSMOOTH", "Tangency between pupil limits"));
    }
    Ok(det)
}

pub(super) fn scan<'a, const N: usize>(
    sys: &'a System,
    x: &'a [D<N>],
    l: &Layout<'a, N>,
    dir: V<N>,
    solver: Solver<'a>,
    reuse: bool,
) -> Result<Scan> {
    let inner = x[sys.inner].x;
    if !(0.0..1.0).contains(&inner) || !x[sys.phase].x.is_finite() {
        return Err(issue("INVALID_SAMPLING", "Invalid annulus or phase"));
    }
    let last = sys.faces.iter().rposition(|f| f.aperture.is_some());
    let symmetric = coaxial(sys, x, dir);
    let Some(last) = last else {
        return Ok(Scan {
            partition: None,
            mirror: None,
            nominal: vec![[None, None]],
            lines: vec![vec![[
                End {
                    rho: inner,
                    rim: None,
                },
                End { rho: 1., rim: None },
            ]]],
            symmetric,
            probes: 0,
            outside_extensions: 0,
            coincident: false,
        });
    };
    let m = sys.rule.spokes;
    let mut p = Search {
        sys,
        x,
        layout: l,
        dir,
        unit: [0.; 2],
        solver,
        // Search probes do not feed the derivative tape. Edge sensitivities
        // have their own independent fixed-root replay in clipped.rs.
        scratch: if reuse {
            Tape::probe()
        } else {
            Tape::default()
        },
        last,
        probes: 0,
        outside_extensions: 0,
        coincident: false,
    };
    let mut partition = if symmetric {
        None
    } else {
        p.partition(m, x[sys.phase].x, reuse)?
    };
    let coincident_before = p.coincident;
    let mut refined = false;
    loop {
        let cuts: Vec<D<0>> = partition
            .as_ref()
            .map(|part| part.cuts.iter().map(|u| D::constant(u.angle)).collect())
            .unwrap_or_default();
        let angles = (0..if symmetric { 1 } else { m })
            .map(|j| match &partition {
                Some(arcs) => arcs.nodes[j].mapped(&cuts).0.x,
                None => x[sys.phase].x + TAU * j as f64 / m as f64,
            })
            .collect::<Vec<_>>();
        let mirror = if reuse && !symmetric {
            Reflection::find(sys, x, dir, &angles)
        } else {
            None
        };
        let center = if !symmetric && inner == 0. {
            Some(
                p.point(0.)
                    .map_err(|e| e.at("stage", "pupilBoundary").at("spoke", 0))?,
            )
        } else {
            None
        };
        let mut lines: Vec<Vec<Span>> = vec![];
        let mut nominal = vec![];
        let mut count = 0;
        for (j, &angle) in angles.iter().enumerate() {
            let pair = mirror.as_ref().map_or(j, |r| r.pairs[j]);
            let (line, touch) = if pair < j {
                (lines[pair].clone(), nominal[pair])
            } else {
                p.unit = [angle.cos(), angle.sin()];
                p.intervals(center.as_ref())
                    .map_err(|e| e.at("spoke", j).at("stage", "pupilBoundary"))?
            };
            count += line.len() * sys.rule.rings * if symmetric { m } else { 1 };
            if count > MAX_POINTS {
                return Err(issue(
                    "INVALID_SAMPLING",
                    "More than 65536 transmitted nodes. Reduce rings or spokes",
                ));
            }
            nominal.push(touch);
            lines.push(line);
        }
        if count == 0 {
            return Err(issue(
                "NO_VALID_WEIGHT",
                "No transmitting interval found. Check apertures, radialScan and spokes",
            )
            .at("boundaryProbes", p.probes));
        }
        if !refined {
            if let Some(part) = p.refine(partition.as_ref(), &angles, &lines)? {
                partition = Some(part);
                p.coincident = coincident_before;
                refined = true;
                continue;
            }
        }
        return Ok(Scan {
            partition,
            mirror,
            nominal,
            lines,
            symmetric,
            probes: p.probes,
            outside_extensions: p.outside_extensions,
            coincident: p.coincident,
        });
    }
}
