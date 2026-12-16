//! Product integration on azimuth arcs separated by actual crossings of
//! the outer circle or two physical aperture edges. Splitting at the
//! change of limiting surface removes a kink in the radial integral.
//! A finite angular pilot can miss a narrow arc. Never infer a transition
//! by interpolating through failed rays, and retain the refinement checks.
use super::super::{forward::Dual as D, pupil, Result};
use super::{unresolved, Probe, Rim, Search, EPS, TAU};

#[derive(Clone, Copy)]
pub struct Cut {
    pub angle: f64,
    pub rim: Rim,
    pub intersection: Option<(Rim, f64)>,
}
pub struct AngularNode {
    arc: usize,
    q: f64,
    weight: f64,
}
pub struct Partition {
    pub cuts: Vec<Cut>,
    pub nodes: Vec<AngularNode>,
    pub samples: Vec<usize>,
    pub allocation_tie: bool,
}
impl AngularNode {
    // The coordinates and the quadrature weights both move with the
    // crossings. The last arc wraps back to the first cut.
    pub fn mapped<const N: usize>(&self, ends: &[D<N>]) -> (D<N>, D<N>) {
        let a = ends[self.arc];
        let b = if self.arc + 1 < ends.len() {
            ends[self.arc + 1]
        } else {
            ends[0] + TAU
        };
        let width = b - a;
        (a + width * self.q, width * (self.weight / TAU))
    }
}

impl Partition {
    fn new(cuts: Vec<Cut>, m: usize) -> Result<Self> {
        // Keep exactly M nodes. When several short and long sectors coexist,
        // reserve four nodes per sector and distribute the rest by angle.
        // Cumulative rounding conserves the budget. Its half-integer changes
        // are discrete topology events, excluded from smooth sensitivities.
        let mut nodes = Vec::with_capacity(m);
        let k = cuts.len();
        let mut allocation_tie = false;
        let mut counts = Vec::with_capacity(k);
        for arc in 0..k {
            let samples = if k > 2 {
                let end = cuts.get(arc + 1).map_or(TAU, |c| c.angle - cuts[0].angle);
                let quota = (m - 4 * k) as f64 * (end / TAU);
                allocation_tie |= (quota.fract() - 0.5).abs() < 1e-10;
                4 * (arc + 1) + quota.round() as usize - nodes.len()
            } else {
                m / k + usize::from(arc < m % k)
            };
            counts.push(samples);
            let panels = samples.div_ceil(64);
            for panel in 0..panels {
                let order = samples / panels + usize::from(panel < samples % panels);
                for &(q, w) in pupil::nodes(order)? {
                    nodes.push(AngularNode {
                        arc,
                        q: (panel as f64 + q) / panels as f64,
                        weight: w / panels as f64,
                    });
                }
            }
        }
        debug_assert_eq!(nodes.len(), m);
        Ok(Self {
            cuts,
            nodes,
            samples: counts,
            allocation_tie,
        })
    }
}

impl<const N: usize> Search<'_, '_, N> {
    fn outer(&mut self, angle: f64) -> Result<Probe> {
        self.unit = [angle.cos(), angle.sin()];
        // For a pupil defined by the physical stop, every point on the
        // nominal outer circle lies on that rim. Suppress only this known
        // contact during the angular pilot. Radial integration still checks
        // the stop and its derivative, including motions that break the tie.
        let matched = self.sys.stop.as_ref().and_then(|s| {
            let ap = self.sys.faces[s.at].aperture.as_ref()?;
            let fixed = self.x[ap.outer].x == self.x[self.sys.radius].x
                && s.center.map(|i| self.x[i].x) == ap.center;
            fixed.then_some(s.at)
        });
        self.probe(super::End { rho: 1., rim: None }, self.last, 0, matched)
    }

    fn crossing(&mut self, mut a: f64, mut b: f64) -> Result<Cut> {
        // a is blocked and b is clear. Probe the full train so an earlier
        // obstruction can take over from the initial candidate.
        let mut outside = self.outer(a)?;
        let mut inside = self.outer(b)?;
        for j in 0..80 {
            let rim = outside
                .blocked
                .ok_or_else(|| unresolved("Lost angular bracket"))?;
            let fa = rim.margin(&outside, self.sys, self.x);
            let fb = rim.margin(&inside, self.sys, self.x);
            if (a - b).abs() <= EPS || fb <= 0. {
                return Ok(Cut {
                    angle: b,
                    rim,
                    intersection: None,
                });
            }
            let sec = fa / (fa - fb);
            let t = if j % 4 == 3 || !(0.0..1.).contains(&sec) {
                0.5
            } else {
                sec
            };
            let angle = a + t * (b - a);
            let mut p = self.outer(angle)?;
            if p.blocked.is_none() {
                // The nominal clipping tolerance is wider than the root
                // tolerance. Use the signed gap to refine inside that band.
                let gap = rim.margin(&p, self.sys, self.x);
                if gap == 0. || gap.abs() * (a - b).abs() <= EPS * (fb - fa) {
                    return Ok(Cut {
                        angle,
                        rim,
                        intersection: None,
                    });
                }
                if gap < 0. {
                    p.blocked = Some(rim);
                }
            }
            if p.blocked.is_some() {
                outside = p;
                a = angle;
            } else {
                inside = p;
                b = angle;
            }
        }
        Err(unresolved("Could not refine angular aperture transition"))
    }

    // An aperture may take over from another while *both* block the
    // nominal outer circle. The first radial pass brackets such changes
    // along the actual clear contour. Only refine a single connected disk.
    // The original radial solver still handles split openings and annuli.
    pub(super) fn refine(
        &mut self,
        part: Option<&Partition>,
        angles: &[f64],
        lines: &[Vec<super::Span>],
    ) -> Result<Option<Partition>> {
        let m = angles.len();
        if m < 16 || lines.iter().any(|p| p.len() != 1 || p[0][0].rho != 0.) {
            return Ok(None);
        }
        let mut pairs = vec![];
        for i in 0..m {
            let j = (i + 1) % m;
            if part.is_some_and(|p| p.nodes[i].arc != p.nodes[j].arc) {
                continue;
            }
            let (a, b) = (lines[i][0][1], lines[j][0][1]);
            if let (Some(r), Some(s)) = (a.rim, b.rim) {
                if r != s && !r.inner && !s.inner {
                    pairs.push((i, j, a, b, r, s));
                }
            }
        }
        let original = part.map_or(0, |p| p.cuts.len());
        if pairs.is_empty() || (original + pairs.len()) * 8 > m || original + pairs.len() < 2 {
            return Ok(None);
        }
        let x: Vec<D<4>> = self.x.iter().map(|v| D::constant(v.x)).collect();
        let layout = super::Layout::new(self.sys, &x);
        let mut solver = self.solver.for_boundary(self.sys, &x);
        let dir = self.dir.map(|a| D::constant(a.x));
        let mut tape = super::Tape::default();
        let mut cuts = part.map_or_else(Vec::new, |p| p.cuts.clone());
        for (i, j, a, b, r, s) in pairs {
            let lo = angles[i];
            let hi = angles[j] + if j == 0 { TAU } else { 0. };
            let mut rho = 0.5 * (a.rho + b.rho);
            let mut angle = 0.5 * (lo + hi);
            let mut found = false;
            for _ in 0..12 {
                self.probes += if self.sys.stop.is_some() { 4 } else { 2 };
                if self.probes > super::MAX_PROBES {
                    return Err(unresolved("Boundary probe budget exceeded"));
                }
                let unit = [angle.cos(), angle.sin()];
                let mut equation = |edge| {
                    super::polar(
                        self.sys,
                        &x,
                        &layout,
                        dir,
                        &mut solver,
                        &mut tape,
                        edge,
                        unit,
                        rho,
                    )
                };
                let (f, g) = (equation(r)?, equation(s)?);
                let Ok(det) = super::determinant(f, g) else {
                    self.coincident = true;
                    return Ok(None);
                };
                // Newton step of F_r(rho,theta) = F_s(rho,theta) = 0.
                let dr = (g.x * f.d[1] - f.x * g.d[1]) / det;
                let da = (g.d[0] * f.x - f.d[0] * g.x) / det;
                if dr.abs().max(da.abs()) < EPS {
                    found = true;
                    break;
                }
                rho += dr;
                angle += da;
                if !(0. < rho && rho < 1. && angle >= lo - (hi - lo) && angle <= hi + (hi - lo)) {
                    return Ok(None);
                }
            }
            if !found || angle < lo - 1e-10 || angle > hi + 1e-10 || rho >= 1. - EPS {
                return Ok(None);
            }
            // A third, tighter opening would invalidate this two-rim cut.
            // A regular transverse intersection of these two is expected.
            self.unit = [angle.cos(), angle.sin()];
            let before = self.coincident;
            let probe = self.point(rho)?;
            self.coincident = before;
            if probe.blocked.is_some()
                || !probe.tied
                || probe.contact.is_some_and(|q| q != r && q != s)
            {
                return Ok(None);
            }
            let base = part.map_or(angles[0], |p| p.cuts[0].angle);
            let angle = base + (angle - base).rem_euclid(TAU);
            cuts.push(Cut {
                angle,
                rim: r,
                intersection: Some((s, rho)),
            });
        }
        cuts.sort_by(|a, b| a.angle.total_cmp(&b.angle));
        for (i, q) in cuts.iter().enumerate() {
            let next = cuts.get(i + 1).map_or(cuts[0].angle + TAU, |p| p.angle);
            if next - q.angle <= 1e-10 {
                return Ok(None);
            }
        }
        Ok(Some(Partition::new(cuts, m)?))
    }

    // Reflect a boundary only when both endpoints of its pilot bracket
    // have the corresponding partners, and an independent ray confirms
    // contact with that same rim. Rounding two independently solved
    // angles can otherwise destroy symmetry of every node on an arc.
    fn reflected_cut(
        &mut self,
        i: usize,
        indices: &[usize],
        cuts: &[Cut],
        grid: &[f64],
        mirror: &super::Reflection,
    ) -> Result<Option<Cut>> {
        let m = grid.len();
        let mate = mirror.pairs[(i + 1) % m];
        if mate >= i || mirror.pairs[i] != (mate + 1) % m {
            return Ok(None);
        }
        let Ok(j) = indices.binary_search(&mate) else {
            return Ok(None);
        };
        let cut = cuts[j];
        let shift = if mirror.axis == 0 {
            std::f64::consts::PI
        } else {
            0.
        };
        let raw = shift - cut.angle;
        let left = grid[i];
        let right = if i + 1 == m {
            grid[0] + TAU
        } else {
            grid[i + 1]
        };
        let angle = raw + TAU * ((0.5 * (left + right) - raw) / TAU).round();
        if !(angle > left && angle < right) {
            return Ok(None);
        }
        let test = self.outer(angle)?;
        Ok(
            (test.blocked.is_none() && test.contact == Some(cut.rim) && !test.tied)
                .then_some(Cut { angle, ..cut }),
        )
    }

    pub(super) fn partition(
        &mut self,
        m: usize,
        phase: f64,
        reuse: bool,
    ) -> Result<Option<Partition>> {
        if m < 16 {
            return Ok(None);
        }
        let angle = |j| phase + TAU * (j as f64) / (m as f64);
        let grid = (0..m).map(angle).collect::<Vec<_>>();
        let mirror = if reuse {
            super::Reflection::find(self.sys, self.x, self.dir, &grid)
        } else {
            None
        };
        let mut blocked = Vec::with_capacity(m);
        for j in 0..m {
            if let Some(k) = mirror.as_ref().map(|r| r.pairs[j]).filter(|&k| k < j) {
                blocked.push(blocked[k]);
                continue;
            }
            let p = self
                .outer(angle(j))
                .map_err(|e| e.at("spoke", j).at("stage", "angularPilot"))?;
            // Retain the ordinary contact test if the grid touches a rim.
            if p.contact.is_some() && p.blocked.is_none() {
                return Ok(None);
            }
            blocked.push(p.blocked.is_some());
        }
        let indices = (0..m)
            .filter(|&i| blocked[i] != blocked[(i + 1) % m])
            .collect::<Vec<_>>();
        if indices.is_empty() || indices.len() * 8 > m {
            return Ok(None);
        }
        let mut cuts = Vec::with_capacity(indices.len());
        for &i in &indices {
            if let Some(r) = &mirror {
                if let Some(cut) = self
                    .reflected_cut(i, &indices, &cuts, &grid, r)
                    .map_err(|e| e.at("spoke", i).at("stage", "angularBoundary"))?
                {
                    cuts.push(cut);
                    continue;
                }
            }
            let (a, b) = (angle(i), angle(i + 1));
            let cut = if blocked[i] {
                self.crossing(a, b)
            } else {
                self.crossing(b, a)
            }
            .map_err(|e| e.at("spoke", i).at("stage", "angularBoundary"))?;
            cuts.push(cut);
        }
        // Sector collapse is a topology change, not an ordinary derivative.
        for (i, cut) in cuts.iter().enumerate() {
            let next = cuts.get(i + 1).map_or(cuts[0].angle + TAU, |v| v.angle);
            if next - cut.angle <= 1e-10 {
                self.coincident = true;
                return Ok(None);
            }
        }
        Ok(Some(Partition::new(cuts, m)?))
    }
}
