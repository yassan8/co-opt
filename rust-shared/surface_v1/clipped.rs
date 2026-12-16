//! Map a weighted Gauss rule into each clear radial interval and azimuth arc.
//! The physical weight remains relative to the full requested annulus.
//! A separate scalar tape caches the active intervals for derivative blocks.
use super::{
    aim::{Layout, Solver},
    boundary::{self, End, Rim, Scan},
    design::{Output, Tape},
    forward::{Dual as D, V},
    issue, pupil,
    train::System,
    weighted::{Metrics, Sum},
    Issue, Result,
};
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    f64::consts::{PI, TAU},
    sync::Arc,
};

pub(super) struct Node<const N: usize> {
    pub id: usize,
    pub uv: [D<N>; 2],
    pub weight: D<N>,
}
pub(super) struct Grid<const N: usize> {
    pub nodes: Vec<Node<N>>,
    fraction: D<N>,
    topology: u64,
    info: Value,
    pub singular: Option<Issue>,
    columns: Option<[bool; N]>,
    pub rotate: bool,
    pub mirror: Option<boundary::Reflection>,
}
impl<const N: usize> Grid<N> {
    // At a nominal rim (in particular a pupil specified at the stop), a
    // change of shape need not move the boundary. Reject only the columns
    // which actually separate it from the specified pupil.
    pub fn mark_columns(&self, out: &mut Output<N>) {
        if let Some(cols) = self.columns {
            for row in &mut out.rows {
                if matches!(row.id.as_str(), "inputWeight" | "areaMm2")
                    || row.id.starts_with("chief.")
                    || row.id.starts_with("firstOrder.")
                    || row.id.starts_with("fieldDirection.")
                {
                    continue;
                }
                row.boundary = Some(Box::new(issue(
                    "NONSMOOTH",
                    "The nominal pupil and an aperture edge move apart",
                )));
                for (d, affected) in row.v.d.iter_mut().zip(cols) {
                    if affected {
                        *d = f64::NAN;
                    }
                }
            }
        }
    }
    pub fn record(&self, out: &mut Output<N>, m: &mut Metrics<N>, radius: D<N>, inner: D<N>) {
        // No artificial blocked node. The remainder has zero flux and is
        // included only in the denominator of transmission.
        m.input = D::constant(1.);
        m.throughput = m.flux;
        m.mask = (m.mask ^ self.topology).wrapping_mul(0x100000001b3);
        out.meta = m.details();
        out.meta["pupilBoundary"] = self.info.clone();
        out.add("clearFraction", self.fraction, "1");
        out.add(
            "clearAreaMm2",
            self.fraction * radius.sq() * (D::constant(1.) - inner.sq()) * PI,
            "mm^2",
        );
    }
}

// Differentiate F(rho,design)=0 on the converged active aperture. Replay
// the same intersections (and stop solve) once for dF/drho, once for dF/dx.
// An axially symmetric value does not imply symmetric perturbations.
struct Derivatives<'a> {
    x: &'a [D<4>],
    primary: Layout<'a, 4>,
    solver: Solver<'a>,
    scratch: Tape,
}
impl Derivatives<'_> {
    fn radius<const N: usize>(
        &mut self,
        sys: &System,
        x: &[D<N>],
        l: &Layout<N>,
        dir: V<N>,
        edge: Rim,
        unit: [D<N>; 2],
        rho: f64,
    ) -> Result<D<N>> {
        self.coordinate(sys, x, l, dir, edge, unit, rho, None)
    }
    fn partials<const N: usize>(
        &mut self,
        sys: &System,
        x: &[D<N>],
        l: &Layout<N>,
        dir: V<N>,
        edge: Rim,
        unit: [D<N>; 2],
        rho: f64,
    ) -> Result<(D<4>, [f64; N])> {
        let t = &mut self.scratch;
        let g = boundary::polar(
            sys,
            self.x,
            &self.primary,
            dir.map(|p| D::constant(p.x)),
            &mut self.solver,
            t,
            edge,
            unit.map(|v| v.x),
            rho,
        )?;
        t.rewind();
        let gradient = boundary::residual(
            sys,
            x,
            l,
            dir,
            &mut self.solver,
            t,
            edge,
            unit,
            D::constant(rho),
        )?;
        Ok((g, gradient.d))
    }
    // At a sector endpoint the unknown is theta on rho = 1 or the pair
    // (rho, theta) on two simultaneously active apertures. At a radial
    // endpoint the unit vector already carries the sector's angle derivative.
    fn coordinate<const N: usize>(
        &mut self,
        sys: &System,
        x: &[D<N>],
        l: &Layout<N>,
        dir: V<N>,
        edge: Rim,
        unit: [D<N>; 2],
        rho: f64,
        cut: Option<&boundary::Cut>,
    ) -> Result<D<N>> {
        let (a, ga) = self.partials(sys, x, l, dir, edge, unit, rho)?;
        if let Some(boundary::Cut {
            angle,
            intersection: Some((other, _)),
            ..
        }) = cut.copied()
        {
            let (b, gb) = self.partials(sys, x, l, dir, other, unit, rho)?;
            let det = boundary::determinant(a, b)?;
            return Ok(D {
                x: angle,
                d: std::array::from_fn(|i| (b.d[0] * ga[i] - a.d[0] * gb[i]) / det),
            });
        }
        let slope = a.d[usize::from(cut.is_some())];
        let r = x[edge.key(sys)].x;
        if !slope.is_finite() || slope.abs() <= 1e-12 * r.max(1e-12) * x[sys.radius].x {
            return Err(issue("NONSMOOTH", "Tangency at a pupil boundary")
                .at("surfaceId", sys.faces[edge.face].shape.id.as_str()));
        }
        Ok(D {
            x: cut.map_or(rho, |c| c.angle),
            d: ga.map(|v| -v / slope),
        })
    }
}
fn describe(sys: &System, e: End) -> Value {
    e.rim.map_or(
        Value::Null,
        |t| json!({"surfaceId":sys.faces[t.face].shape.id,"edge":if t.inner{"inner"}else{"outer"}}),
    )
}

pub(super) fn build<const N: usize>(
    sys: &System,
    x: &[D<N>],
    l: &Layout<N>,
    dir: V<N>,
    work: &[D<4>],
    aim: &Solver,
    tape: &mut Tape,
) -> Result<Grid<N>> {
    let rule = &sys.rule;
    let scan: Arc<Scan> = if tape.replay {
        let i = tape.scan_pos;
        tape.scan_pos += 1;
        tape.scans
            .get(i)
            .cloned()
            .ok_or_else(|| issue("NONSMOOTH", "Missing pupil intervals during replay"))?
    } else {
        let s = Arc::new(boundary::scan(
            sys,
            x,
            l,
            dir,
            aim.for_boundary(sys, work),
            N == 0 && tape.value_only && !sys.collect_events && sys.selected.is_empty(),
        )?);
        tape.scans.push(s.clone());
        s
    };
    let var = if N > 0 {
        x.iter().map(|v| D::<4>::constant(v.x)).collect::<Vec<_>>()
    } else {
        vec![]
    };
    let mut ad = (N > 0).then(|| Derivatives {
        x: &var,
        primary: Layout::new(sys, &var),
        solver: aim.for_boundary(sys, &var),
        scratch: Tape::default(),
    });
    let m = rule.spokes;
    let r = x[sys.radius];
    let inner = x[sys.inner];
    let area = (D::constant(1.) - inner.sq()) * m as f64;
    let mut singular = scan.coincident.then(|| {
        issue(
            "NONSMOOTH",
            "Coincident aperture edges or contact with a pupil endpoint",
        )
    });
    let mut columns: Option<[bool; N]> = None;
    let mut mass = Sum::default();
    let mut topology = 0xcbf29ce484222325u64;
    let mut hash = |v: usize| topology = (topology ^ v as u64).wrapping_mul(0x100000001b3);
    let mut sides = vec![];
    let mut limiting = BTreeSet::new();
    let mut max_intervals = 0;
    let mut empty = 0;
    let mut spans = vec![];
    let mut min = 1_f64;
    let mut max = 0_f64;
    let mut cuts = Vec::new();
    let mut crossings = vec![];
    if let Some(partition) = &scan.partition {
        hash(partition.cuts.len());
        if partition.cuts.len() > 2 {
            for &count in &partition.samples {
                hash(count);
            }
            if partition.allocation_tie {
                singular = Some(issue("NONSMOOTH", "Changing angular sample allocation"));
            }
        }
        for cut in &partition.cuts {
            hash(2 * cut.rim.face + 1 + usize::from(cut.rim.inner));
            if let Some((other, rho)) = cut.intersection {
                hash(2 * other.face + 1 + usize::from(other.inner));
                crossings.push(json!({"angleRad":cut.angle,"rho":rho,
                    "fromSurfaceId":sys.faces[cut.rim.face].shape.id,
                    "toSurfaceId":sys.faces[other.face].shape.id}));
            }
            let angle = D::constant(cut.angle);
            let mut active = angle;
            if let Some(a) = &mut ad {
                let unit = [angle.cos(), angle.sin()];
                match a.coordinate(
                    sys,
                    x,
                    l,
                    dir,
                    cut.rim,
                    unit,
                    cut.intersection.map_or(1., |q| q.1),
                    Some(cut),
                ) {
                    Ok(theta) => active = theta,
                    Err(err) if matches!(err.code, "NONSMOOTH" | "SINGULAR_DERIVATIVE") => {
                        singular = Some(err.at("stage", "angularBoundaryDerivative"));
                    }
                    Err(e) => return Err(e.at("stage", "angularBoundaryDerivative")),
                }
            }
            cuts.push(active);
        }
    }
    for j in 0..m {
        let line = &scan.lines[j % scan.lines.len()];
        let (angle, factor) = match &scan.partition {
            Some(arcs) => {
                let (theta, w) = arcs.nodes[j].mapped(&cuts);
                (theta, w * m as f64)
            }
            None => (x[sys.phase] + TAU * j as f64 / m as f64, D::constant(1.)),
        };
        let unit = [angle.cos(), angle.sin()];
        for (i, &edge) in scan.nominal[j % scan.nominal.len()].iter().enumerate() {
            if let Some(e) = edge {
                hash(2 * e.face + 1 + usize::from(e.inner));
                let flags = columns.get_or_insert([false; N]);
                if let Some(a) = &mut ad {
                    let target = if i == 0 { inner } else { D::constant(1.) };
                    match a.radius(sys, x, l, dir, e, unit, target.x) {
                        Ok(z) => {
                            for (k, d) in (z - target).d.into_iter().enumerate() {
                                flags[k] |= d.abs() > 2e-11 * (1. + target.d[k].abs());
                            }
                        }
                        Err(err) if matches!(err.code, "NONSMOOTH" | "SINGULAR_DERIVATIVE") => {
                            singular = Some(err.at("spoke", j))
                        }
                        Err(err) => {
                            return Err(err.at("stage", "nominalPupilDerivative").at("spoke", j))
                        }
                    }
                }
            } else {
                hash(0);
            }
        }
        hash(line.len());
        max_intervals = max_intervals.max(line.len());
        empty += usize::from(line.is_empty());
        for span in line {
            let mut ends = [D::default(); 2];
            for (i, &e) in span.iter().enumerate() {
                let Some(edge) = e.rim else {
                    hash(0);
                    ends[i] = if i == 0 { inner } else { D::constant(1.) };
                    continue;
                };
                hash(2 * edge.face + 1 + usize::from(edge.inner));
                limiting.insert(sys.faces[edge.face].shape.id.as_str());
                ends[i] = match &mut ad {
                    None => D::constant(e.rho),
                    Some(a) => match a.radius(sys, x, l, dir, edge, unit, e.rho) {
                        Ok(q) => q,
                        Err(err) if matches!(err.code, "NONSMOOTH" | "SINGULAR_DERIVATIVE") => {
                            singular = Some(err.at("spoke", j));
                            D::constant(e.rho)
                        }
                        Err(e) => {
                            return Err(e.at("stage", "pupilBoundaryDerivative").at("spoke", j))
                        }
                    },
                };
            }
            let [a, b] = ends;
            if !(0. <= a.x && a.x < b.x && b.x <= 1.) {
                return Err(issue("UNRESOLVED_PUPIL", "Invalid radial interval"));
            }
            let width = (b - a) * (b + a);
            let weight = width / area * factor;
            mass.add(weight);
            min = min.min(b.x);
            max = max.max(b.x);
            spans.push((unit, a, b, width, weight, factor));
            if sys.details && !tape.replay && j < scan.lines.len() {
                sides.push(json!({"spoke":j,"angleRad":angle.x,"angularWeight":factor.x/m as f64,"rho":[a.x,b.x],"from":describe(sys,span[0]),"to":describe(sys,span[1])}));
            }
        }
    }
    let count = spans.len() * rule.rings;
    if sys.selected.iter().any(|&k| k >= count) {
        return Err(issue(
            "INVALID_SAMPLING",
            "Selected ray is outside the transmitted node set",
        ));
    }
    let fraction = mass.value();
    if !fraction.finite() || fraction.x <= 0. || fraction.x > 1. + 2e-12 {
        return Err(issue("UNRESOLVED_PUPIL", "Invalid clear pupil fraction"));
    }
    let mut nodes = Vec::with_capacity(count);
    for &(q, w) in pupil::nodes(rule.rings)? {
        for &(unit, a, b, width, fraction, factor) in &spans {
            // In an asymmetric pupil, odd radial powers need not average to
            // zero. Integrating in rho avoids sqrt(q) at the central endpoint.
            let (rho, weight) = match rule.radial_variable {
                pupil::RadialVariable::SquaredRadius => ((a.sq() + width * q).sqrt(), fraction),
                pupil::RadialVariable::Radius => {
                    let rho = a + (b - a) * q;
                    (rho, (b - a) * rho * 2. / area * factor)
                }
            };
            nodes.push(Node {
                id: nodes.len(),
                uv: unit.map(|u| u * rho),
                weight: weight * w,
            });
        }
    }
    // The detector coordinates must rotate about the same origin. Preserve
    // independent ray paths for requested events, selections and gradients.
    let rotate = N == 0
        && tape.value_only
        && scan.symmetric
        && max_intervals == 1
        && m > 1
        && !sys.collect_events
        && sys.selected.is_empty()
        && [
            sys.detector.origin[0],
            sys.detector.origin[1],
            sys.detector.angles[0],
            sys.detector.angles[1],
        ]
        .into_iter()
        .all(|k| x[k].x == 0.);
    let pairs = scan.mirror.as_ref().map_or(0, |r| {
        r.pairs.iter().enumerate().filter(|(i, j)| *i > **j).count()
    });
    let mirror = scan
        .mirror
        .clone()
        .filter(|_| max_intervals == 1 && empty == 0);
    let reflected = if mirror.is_some() {
        pairs * rule.rings
    } else {
        0
    };
    let mut info = json!({"kind":"transmitted","radialVariable":rule.radial_variable,
        "azimuth":if cuts.is_empty() {"uniform"} else {"rimArcs"},"arcCount":cuts.len(),
        "reflectedNodes":reflected,"integrationTraces":if rotate{rule.rings}else{count-reflected},"rotatedNodes":if rotate{count-rule.rings}else{0},"radialScan":rule.radial_scan,"probes":scan.probes,
        "rotationalSymmetry":scan.symmetric,"scannedSpokes":if scan.probes==0{0}else{scan.lines.len()-pairs},
        "intervalCount":spans.len(),"maxIntervalsPerSpoke":max_intervals,"emptySpokes":empty,
        "limitingSurfaceIds":limiting,"clearFraction":fraction.x,"excludedFraction":(1.-fraction.x).max(0.),
        "outerRangeMm":[min*r.x,max*r.x],"coincident":scan.coincident,"nominalContact":columns.is_some(),"nominalPointCount":rule.count()});
    if let Some(p) = scan.partition.as_ref().filter(|p| p.cuts.len() > 2) {
        info["samplesPerArc"] = json!(p.samples);
    }
    if !crossings.is_empty() {
        info["apertureCrossings"] = json!(crossings);
    }
    if scan.outside_extensions > 0 {
        info["outsideExtensionProbes"] = json!(scan.outside_extensions);
    }
    if !sides.is_empty() {
        if !cuts.is_empty() {
            info["rimAnglesRad"] = json!(cuts.iter().map(|a| a.x).collect::<Vec<_>>());
        }
        info["intervals"] = json!(sides);
    }
    Ok(Grid {
        columns,
        rotate,
        mirror,
        nodes,
        fraction,
        topology,
        info,
        singular,
    })
}

pub(super) fn points<'a, const N: usize>(
    sys: &'a System,
    x: &'a [D<N>],
    grid: &mut Option<Grid<N>>,
) -> Result<Box<dyn Iterator<Item = Node<N>> + 'a>> {
    if let Some(g) = grid {
        return Ok(Box::new(std::mem::take(&mut g.nodes).into_iter()));
    }
    let source = sys.rule.samples(x[sys.inner], x[sys.phase])?;
    Ok(Box::new(source.map(move |p| {
        if sys.dense_validation {
            let count = sys.rule.count() as f64;
            let t = (p.id as f64 + 0.5) / count;
            let rho = (x[sys.inner].sq() * (1. - t) + t).sqrt();
            let theta = x[sys.phase] + std::f64::consts::PI * (3. - 5_f64.sqrt()) * p.id as f64;
            Node {
                id: p.id,
                uv: [theta.cos() * rho, theta.sin() * rho],
                weight: D::constant(1. / count),
            }
        } else {
            Node {
                id: p.id,
                uv: p.uv,
                weight: D::constant(p.weight),
            }
        }
    })))
}
