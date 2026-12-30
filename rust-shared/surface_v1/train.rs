//! The optical train uses absolute right-handed poses and explicit index
//! values for this wavelength. A sequential gap offsets all following poses.
use super::{
    design::*,
    forward::{add, dot, scale, sub, values, Dual as D, V},
    intersect::{exit, vec_keys, Action, Range, Ray},
    issue, pupil,
    shape::Shape,
    weighted::{self, Hit, Reference},
    Issue, Result,
};
use serde_json::{json, Value};
use std::collections::BTreeSet;

pub struct Placement {
    pub origin: [Key; 3],
    pub angles: [Key; 3],
}
#[derive(Clone, Copy)]
pub struct Frame<const N: usize> {
    pub origin: V<N>,
    pub axes: [V<N>; 3],
    // A zero tilt can still be an active optimization variable.
    pub(super) aligned: bool,
    clear_sag: Option<super::spatial::I>,
}
impl Placement {
    pub fn read(b: &mut Book, prefix: &str, v: &Value, default: [f64; 3]) -> Result<Self> {
        if !v.is_null() {
            only(v, &["originMm", "anglesRad"])?
        }
        let pos = match v.get("originMm") {
            None => default,
            Some(a) => fixed(a, "originMm")?,
        };
        let angles = match v.get("anglesRad") {
            None => [0.; 3],
            Some(a) => fixed(a, "anglesRad")?,
        };
        Ok(Self {
            origin: vec_keys(b, &format!("{prefix}.origin"), pos, "mm")?,
            angles: vec_keys(b, &format!("{prefix}.rotation"), angles, "rad")?,
        })
    }
    pub fn frame<const N: usize>(&self, x: &[D<N>]) -> Frame<N> {
        let [a, b, c] = self.angles.map(|k| x[k]);
        let (sa, ca, sb, cb, sc, cc) = (a.sin(), a.cos(), b.sin(), b.cos(), c.sin(), c.cos());
        Frame {
            aligned: [a, b, c]
                .iter()
                .all(|angle| angle.x == 0. && angle.d.iter().all(|&v| v == 0.)),
            clear_sag: None,
            origin: self.origin.map(|k| x[k]),
            axes: [
                [cc * cb, sc * cb, -sb],
                [cc * sb * sa - sc * ca, sc * sb * sa + cc * ca, cb * sa],
                [cc * sb * ca + sc * sa, sc * sb * ca - cc * sa, cb * ca],
            ],
        }
    }
}
impl<const N: usize> Frame<N> {
    pub fn dir_local(&self, v: V<N>) -> V<N> {
        if self.aligned {
            return v;
        }
        self.axes.map(|axis| dot(axis, v))
    }
    pub fn dir_world(&self, v: V<N>) -> V<N> {
        if self.aligned {
            return v;
        }
        add(
            scale(self.axes[0], v[0]),
            add(scale(self.axes[1], v[1]), scale(self.axes[2], v[2])),
        )
    }
    pub fn local(&self, p: V<N>) -> V<N> {
        self.dir_local(sub(p, self.origin))
    }
    pub fn world(&self, p: V<N>) -> V<N> {
        add(self.dir_world(p), self.origin)
    }
    pub fn ray(&self, r: Ray<N>) -> Ray<N> {
        Ray {
            o: self.local(r.o),
            d: self.dir_local(r.d),
        }
    }
}
pub struct Aperture {
    pub center: [f64; 2],
    pub outer: Key,
    pub inner: Key,
}
impl Aperture {
    pub fn read(b: &mut Book, id: &str, v: &Value) -> Result<Option<Self>> {
        if v.is_null() {
            return Ok(None);
        }
        only(v, &["centerMm", "outerRadiusMm", "innerRadiusMm"])?;
        let center = if let Some(c) = v.get("centerMm") {
            fixed(c, "centerMm")?
        } else {
            [0., 0.]
        };
        let r = finite(&v["outerRadiusMm"], "outerRadiusMm")?;
        let e = number(v, "innerRadiusMm", 0.)?;
        if !(e >= 0. && e < r) {
            return Err(invalid("Expected 0 <= inner radius < outer radius"));
        }
        Ok(Some(Self {
            center,
            outer: b.add(format!("{id}.outerRadius"), r, "mm")?,
            inner: b.add(format!("{id}.innerRadius"), e, "mm")?,
        }))
    }
    pub fn limit<const N: usize>(&self, p: V<N>, x: &[D<N>]) -> f64 {
        let r = (p[0].x - self.center[0]).hypot(p[1].x - self.center[1]);
        let clearance = x[self.outer].x - r;
        if x[self.inner].x > 0. {
            clearance.min(r - x[self.inner].x)
        } else {
            clearance
        }
    }
}
pub struct Face {
    pub shape: Shape,
    pub(super) physical: Option<Box<super::physical::Effects>>,
    pub(super) aim_reference: Option<Box<super::shadow::Reference>>,
    pub pose: Placement,
    pub range: Range,
    // An explicit search range is a constraint, including during aiming.
    pub(super) default_range: bool,
    pub action: Action,
    pub nout: Option<Key>,
    pub aperture: Option<Aperture>,
    pub trans: Key,
    pub gap: Option<Key>,
}
impl Face {
    // Films and ideal plates act on amplitude and polarization after the
    // interface. Only the diffractive phase gradient changes the outgoing
    // direction. Use this predicate exclusively for geometry-only shortcuts.
    pub(super) fn diffracts(&self) -> bool {
        self.physical.as_ref().is_some_and(|fx| fx.diffraction.is_some())
    }

    pub fn read(b: &mut Book, v: &Value) -> Result<Self> {
        only(
            v,
            &[
                "surfaceId",
                "shape",
                "pose",
                "range",
                "interaction",
                "nOut",
                "aperture",
                "transmission",
                "physical",
                "gapMm",
            ],
        )?;
        let shape = Shape::compile(v, b)?;
        let id = &shape.id;
        let pose = Placement::read(b, id, &v["pose"], [0.; 3])?;
        let action = Action::parse(v)?;
        let nout = if action == Action::Refract {
            let n = finite(&v["nOut"], "nOut")?;
            if n <= 0. {
                return Err(invalid("Expected positive output index"));
            }
            Some(b.add(format!("{id}.nOut"), n, "1")?)
        } else {
            if v.get("nOut").is_some() {
                return Err(invalid("Only refracting interfaces set nOut"));
            }
            None
        };
        let aperture = Aperture::read(b, id, &v["aperture"])?;
        if let (super::shape::Base::MultiZone(p), Some(ap)) = (&shape.base, &aperture) {
            if p.0
                .last()
                .is_some_and(|z| z.inner >= b.vars[ap.outer].value)
            {
                return Err(
                    invalid("Every aspheric zone must start inside the clear aperture")
                        .at("surfaceId", id.as_str()),
                );
            }
        }
        let a = number(v, "transmission", 1.)?;
        if !(0.0..=1.0).contains(&a) {
            return Err(invalid("Expected intensity transmission in 0..1"));
        }
        let trans = b.add(format!("{id}.transmission"), a, "1")?;
        let gap = v
            .get("gapMm")
            .map(|q| b.add(format!("{id}.gap"), finite(q, "gapMm")?, "mm"))
            .transpose()?;
        let range = Range::read(v, aperture.as_ref().map_or(1., |a| b.vars[a.outer].value))?;
        let aim_reference = if aperture.is_some() && v.get("range").is_none() {
            super::shadow::reference(&shape)
        } else {
            None
        };
        Ok(Self {
            shape,
            physical: super::physical::Effects::parse(&v["physical"])?,
            aim_reference,
            pose,
            range,
            default_range: v.get("range").is_none(),
            action,
            nout,
            aperture,
            trans,
            gap,
        })
    }
}
#[derive(Clone, Copy)]
pub enum Field {
    Parallel([Key; 3]),
    Object([Key; 3]),
    Image([Key; 2], [f64; 2]),
}
pub struct System {
    pub faces: Vec<Face>,
    pub detector: Placement,
    pub start: Placement,
    pub field: Field,
    pub stop: Option<super::aim::Stop>,
    pub index: Key,
    pub rule: pupil::Rule,
    pub radius: Key,
    pub inner: Key,
    pub phase: Key,
    pub mode: Reference,
    pub wavelength: f64,
    pub chief: bool,
    pub first_order: Option<f64>,
    pub geometric: bool,
    pub illumination: Vec<Key>,
    pub selected: BTreeSet<usize>,
    pub details: bool,
    pub collect_events: bool,
    pub dense_validation: bool,
    pub wave: Option<super::wave::Wave>,
}
fn flag(v: &Value, key: &str, default: bool) -> Result<bool> {
    match v.get(key) {
        None => Ok(default),
        Some(x) => x
            .as_bool()
            .ok_or_else(|| invalid(format!("{key} must be boolean"))),
    }
}
pub fn compile_faces(b: &mut Book, v: &Value) -> Result<Vec<Face>> {
    let rows = v["surfaces"]
        .as_array()
        .filter(|a| !a.is_empty() && a.len() <= 256)
        .ok_or_else(|| invalid("Expected 1..256 interfaces"))?;
    let mut ids = BTreeSet::new();
    for r in rows {
        let id = ident(r, "surfaceId")?;
        if !ids.insert(id)
            || matches!(
                id,
                "detector"
                    | "pupil"
                    | "field"
                    | "ray"
                    | "weight"
                    | "check"
                    | "measurement"
                    | "wavefront"
                    | "spectrum"
                    | "fields"
                    | "nIn"
            )
        {
            return Err(invalid(format!("Duplicate or reserved surface ID {id}")));
        }
    }
    rows.iter()
        .map(|r| Face::read(b, r).map_err(|e| e.at("surfaceId", r["surfaceId"].clone())))
        .collect()
}
impl System {
    pub fn read(b: &mut Book, v: &Value) -> Result<Self> {
        let rule = pupil::check_usage(v)?;
        let wavelength = finite(&v["wavelengthNm"], "wavelengthNm")?;
        if wavelength <= 0. {
            return Err(invalid("Expected wavelength in nm"));
        }
        let n = number(v, "nIn", 1.)?;
        if n <= 0. {
            return Err(invalid("Invalid input index"));
        }
        let index = b.add("nIn", n, "1")?;
        let r = finite(&v["pupilRadiusMm"], "pupilRadiusMm")?;
        if r <= 0. {
            return Err(issue("INVALID_SAMPLING", "Pupil radius must be positive"));
        }
        let radius = b.add("pupil.radius", r, "mm")?;
        let inner = b.add("pupil.innerRatio", rule.inner_ratio, "1")?;
        let phase = b.add("pupil.phase", rule.phase_rad, "rad")?;
        let start = Placement::read(
            b,
            "pupil",
            &v["pupilPose"],
            [0., 0., number(v, "originZMm", 0.)?],
        )?;
        let detector = Placement::read(
            b,
            "detector",
            &v["detectorPose"],
            [0., 0., number(v, "detectorZMm", 0.)?],
        )?;
        let field = match v.get("field") {
            None => Field::Parallel(vec_keys(b, "field.direction", [0., 0., 1.], "1")?),
            Some(f) => match ident(f, "kind")? {
                "parallel" => {
                    only(f, &["kind", "direction"])?;
                    Field::Parallel(vec_keys(
                        b,
                        "field.direction",
                        fixed(&f["direction"], "direction")?,
                        "1",
                    )?)
                }
                "object" => {
                    only(f, &["kind", "objectMm"])?;
                    Field::Object(vec_keys(
                        b,
                        "field.object",
                        fixed(&f["objectMm"], "objectMm")?,
                        "mm",
                    )?)
                }
                "imageHeight" => {
                    only(f, &["kind", "xyMm", "initialSlopes"])?;
                    let [a, c] = fixed(&f["xyMm"], "xyMm")?;
                    let seed = if let Some(s) = f.get("initialSlopes") {
                        fixed(s, "initialSlopes")?
                    } else {
                        [0.; 2]
                    };
                    Field::Image(
                        [
                            b.add("field.image.x", a, "mm")?,
                            b.add("field.image.y", c, "mm")?,
                        ],
                        seed,
                    )
                }
                _ => return Err(invalid("Unknown field kind")),
            },
        };
        let faces = compile_faces(b, v)?;
        let stop = super::aim::Stop::read(b, v, &faces, &rule.domain)?;
        let mode = match v.get("spotReference") {
            Some(v) => {
                serde_json::from_value(v.clone()).map_err(|_| invalid("Invalid spotReference"))?
            }
            None => Reference::Chief,
        };
        let chief = flag(v, "includeReference", true)?;
        let geometric = flag(v, "geometricChief", false)?;
        let details = flag(v, "returnRays", false)?;
        let collect_events = match v.get("rayDetail").map(Value::as_str) {
            None | Some(Some("events")) => details,
            Some(Some("intercepts")) => false,
            _ => return Err(invalid("rayDetail must be events or intercepts")),
        };
        let selected: BTreeSet<usize> = match v.get("traceRayIds") {
            Some(v) => {
                serde_json::from_value(v.clone()).map_err(|_| invalid("Invalid traceRayIds"))?
            }
            None => BTreeSet::new(),
        };
        if selected.len() > 128
            || selected.iter().any(|&i| {
                i >= if rule.transmitted() {
                    65536
                } else {
                    rule.count()
                }
            })
        {
            return Err(invalid("Select at most 128 valid pupil IDs"));
        }
        let mut illumination = vec![];
        if let Some(a) = v.get("intensity") {
            if rule.transmitted() {
                return Err(issue(
                    "UNSUPPORTED_SAMPLING",
                    "A per-node intensity table cannot be remapped to moving pupil intervals",
                ));
            }
            let a = a
                .as_array()
                .filter(|a| a.len() == rule.count())
                .ok_or_else(|| invalid("intensity length must match pupil"))?;
            for (j, q) in a.iter().enumerate() {
                let value = finite(q, "intensity")?;
                if value < 0. {
                    return Err(issue("INVALID_SAMPLING", "Negative intensity"));
                }
                illumination.push(b.add(format!("weight.{j}.intensity"), value, "1")?)
            }
        }
        Ok(Self {
            faces,
            detector,
            start,
            field,
            stop,
            index,
            rule,
            radius,
            phase,
            inner,
            mode,
            wavelength,
            chief,
            first_order: super::linear::read(v, chief)?,
            geometric,
            illumination,
            selected,
            details,
            collect_events,
            dense_validation: false,
            wave: super::wave::Wave::read(b, v)?,
        })
    }
    pub fn frames<const N: usize>(&self, x: &[D<N>]) -> (Vec<Frame<N>>, Frame<N>) {
        let mut z = D::default();
        let frames = self
            .faces
            .iter()
            .enumerate()
            .map(|(idx, s)| {
                let mut f = s.pose.frame(x);
                if self.stop.as_ref().is_some_and(|stop| idx < stop.at) {
                    if let (Some(reference), Some(ap)) = (&s.aim_reference, &s.aperture) {
                        f.clear_sag = super::shadow::envelope(&s.shape, &reference.base, ap, x);
                    }
                }
                f.origin[2] = f.origin[2] + z;
                if let Some(k) = s.gap {
                    z = z + x[k]
                }
                f
            })
            .collect();
        let mut detector = self.detector.frame(x);
        detector.origin[2] = detector.origin[2] + z;
        (frames, detector)
    }
}
pub(super) struct Track<const N: usize> {
    pub(super) t: D<N>,
    pub(super) p: V<N>,
    pub(super) n: V<N>,
    pub(super) d: V<N>,
    pub(super) opl: D<N>,
    pub(super) uv: Option<[D<N>; 2]>,
}
pub struct Path<const N: usize> {
    pub xy: Option<[D<N>; 2]>,
    pub opl: D<N>,
    pub phase: D<N>,
    pub trans: D<N>,
    pub dir: V<N>,
    pub singular: Option<Issue>,
    pub events: Vec<Value>,
    pub(super) tracked: Vec<Track<N>>,
    pub blocked: Option<String>,
}
impl<const N: usize> Path<N> {
    fn reflected(&self, axis: usize) -> Self {
        let mut r = self.rotated(0.);
        if let Some(xy) = &mut r.xy {
            xy[axis] = -xy[axis];
        }
        r.dir[axis] = -r.dir[axis];
        r
    }
    fn rotated(&self, angle: f64) -> Self {
        debug_assert!(self.tracked.is_empty() && self.events.is_empty());
        let (s, c) = angle.sin_cos();
        let turn = |[x, y]: [D<N>; 2]| [x * c - y * s, y * c + x * s];
        let [a, b] = turn([self.dir[0], self.dir[1]]);
        Self {
            xy: self.xy.map(turn),
            opl: self.opl,
            phase: self.phase,
            trans: self.trans,
            dir: [a, b, self.dir[2]],
            singular: self.singular.clone(),
            events: vec![],
            tracked: vec![],
            blocked: self.blocked.clone(),
        }
    }
}
#[derive(Clone, Copy)]
pub(super) enum TraceTarget {
    Face(usize),
    // Auxiliary equation for stop aiming only. Physical tracing always
    // starts over and terminates at the first obstructing aperture.
    StopBeyondClip(usize),
    StopTangent(usize),
    // A spot operand either targets the detector or a numbered face.
    Spot(Option<usize>),
    // Evaluate the outgoing line at the back vertex, including the signed
    // continuation from the last physical intercept to that reference plane.
    Power,
}
impl System {
    // Both compact and full traces obey exactly the same moving-rim convention.
    #[inline]
    fn blocked<const N: usize>(
        &self,
        idx: usize,
        target: Option<TraceTarget>,
        x: &[D<N>],
        point: V<N>,
        distance: f64,
        path: &mut Path<N>,
    ) -> bool {
        let surface = &self.faces[idx];
        let id = &surface.shape.id;
        if let Some(ap) = &surface.aperture {
            let clearance = ap.limit(point, x);
            // The spot solver ties a conventional ring to the stop
            // radius. Its outermost nodes stay on the moving rim.
            // All unrelated aperture boundaries remain nonsmooth.
            let aim_tol = 4e-12 + 2e-13 * x[ap.outer].x;
            let rim = matches!(target, Some(TraceTarget::Spot(_)))
                && self.stop.as_ref().is_some_and(|s| s.at == idx)
                && x[ap.outer].x == x[self.radius].x
                && clearance.abs() <= aim_tol
                && ((point[0].x - ap.center[0]).hypot(point[1].x - ap.center[1]) - x[ap.outer].x)
                    .abs()
                    <= aim_tol;
            let tolerance = if rim || matches!(target, Some(TraceTarget::Power)) {
                aim_tol
            } else {
                0.
            };
            if clearance.abs() <= surface.range.tol(distance) && !rim {
                path.singular = Some(
                    issue("NONSMOOTH", "Ray on aperture boundary").at("surfaceId", id.as_str()),
                )
            }
            if clearance < -tolerance {
                path.blocked = Some(id.clone());
                return true;
            }
        }
        false
    }
    pub(super) fn follow<const N: usize>(
        &self,
        x: &[D<N>],
        tape: &mut Tape,
        frames: &[Frame<N>],
        det: Frame<N>,
        mut ray: Ray<N>,
        ignore: bool,
        collect: bool,
        target: Option<TraceTarget>,
        mut probe: Option<&mut super::boundary::Probe>,
    ) -> Result<Path<N>> {
        let (stop, allow_extension) = match target {
            Some(TraceTarget::Face(i)) => (Some(i), false),
            Some(TraceTarget::Spot(_) | TraceTarget::Power) => (None, false),
            Some(TraceTarget::StopBeyondClip(i) | TraceTarget::StopTangent(i)) => (Some(i), true),
            None => (None, false),
        };
        let mut clipped = false;
        let mut path = Path {
            xy: None,
            opl: D::default(),
            phase: D::default(),
            trans: D::constant(1.),
            dir: ray.d,
            singular: None,
            events: vec![],
            tracked: vec![],
            blocked: None,
        };
        // Spots use hit coordinates and the actual clipping decisions. No
        // optical path, phase or throughput is read from a spot-only path.
        let image_path =
            probe.is_none() && stop.is_none() && !matches!(target, Some(TraceTarget::Spot(_)));
        let mut medium = x[self.index];
        // Subtract one constant path per segment before comparing rays.
        // |t| minus the vertex separation is the local sag difference
        // plus t*(1-dz) for forward propagation. The omitted vertex term
        // is common to the chief and all transmitted rays, also under AD.
        let excess = |t: D<N>, d: V<N>| {
            if t.x < 0. {
                -t * (d[2] + 1.)
            } else if d[2].x > 0. {
                t * (d[0].sq() + d[1].sq()) / (d[2] + 1.)
            } else {
                t * (D::constant(1.) - d[2])
            }
        };
        let mut prev = match self.field {
            Field::Object(_) => D::default(),
            _ => ray.o[2] - x[self.start.origin[2]],
        };
        for (idx, (surface, f)) in self.faces.iter().zip(frames).enumerate() {
            let id = &surface.shape.id;
            let local = f.ray(ray);
            // Test before consuming a root from the derivative tape. Do
            // not take shortcuts during aiming or a boundary derivative.
            if !ignore
                && probe.is_none()
                && surface.action == Action::Refract
                && self.stop.as_ref().is_some_and(|s| idx > s.at)
                && super::boundary::outside_on_sag_side(surface, local, x).is_some()
            {
                path.blocked = Some(id.clone());
                return Ok(path);
            }
            if !collect
                && probe.is_none()
                && matches!(target, Some(TraceTarget::Face(_) | TraceTarget::Spot(_)))
                && surface.default_range
                && surface.aim_reference.is_none()
                && !surface.diffracts()
                && surface.shape.comps.is_empty()
            {
                use super::shape::Base;
                let base = match surface.shape.base {
                    Base::Conic { c, k } => Some((x[c], x[k])),
                    Base::Plane => Some((D::default(), D::default())),
                    _ => None,
                };
                if let Some((c, k)) = base {
                    let last = stop == Some(idx)
                        || matches!(target,Some(TraceTarget::Spot(Some(i))) if i==idx);
                    let next = surface.nout.map_or(medium, |i| x[i]);
                    if let Some((advanced, t)) = super::intersect::compact::advance(
                        &local,
                        surface.range,
                        c,
                        k,
                        if last { Action::Pass } else { surface.action },
                        medium,
                        next,
                        tape,
                    ) {
                        if stop != Some(idx)
                            && !ignore
                            && self.blocked(idx, target, x, advanced.o, t, &mut path)
                        {
                            return Ok(path);
                        }
                        if last {
                            path.xy = Some([advanced.o[0], advanced.o[1]]);
                            return Ok(path);
                        }
                        medium = next;
                        ray = Ray {
                            o: f.world(advanced.o),
                            d: f.dir_world(advanced.d),
                        };
                        continue;
                    }
                }
            }
            let mut fallback = None;
            if let (Some(z), Some(reference), Some(ap)) =
                (f.clear_sag, &surface.aim_reference, &surface.aperture)
            {
                if probe.is_none()
                    && super::shadow::misses(
                        local,
                        surface.range,
                        z,
                        ap,
                        x,
                        &surface.shape,
                        &reference.base,
                    )
                {
                    if !ignore {
                        path.blocked = Some(id.clone());
                        return Ok(path);
                    }
                    if stop.is_some() {
                        // The chart may cover more than the circular aperture.
                        // Continue to use the exact surface wherever it exists.
                        fallback = Some(reference.continuation.as_ref().unwrap_or(&reference.base));
                    }
                }
            }
            let intersect = |shape: &Shape, tape: &mut Tape| {
                shape.intersect_graph_or_patch(
                    local,
                    surface.range,
                    x,
                    tape,
                    clipped && surface.default_range && surface.action != Action::Reflect,
                )
            };
            // Only a proven miss can use the auxiliary graph. Record the
            // choice so the derivative pass replays exactly the same root.
            let hit = match fallback {
                None => intersect(&surface.shape, tape),
                Some(reference) if tape.replay => {
                    let use_reference = tape.take()?[0] != 0.;
                    intersect(
                        if use_reference {
                            reference
                        } else {
                            &surface.shape
                        },
                        tape,
                    )
                }
                Some(reference) => {
                    let at = tape.records.len();
                    tape.push([0.; 4]);
                    match intersect(&surface.shape, tape) {
                        Ok(e) => Ok(e),
                        Err(e) if e.code == "NO_HIT" || e.code == "OUTSIDE_DOMAIN" => {
                            tape.records.truncate(at);
                            tape.push([1., 0., 0., 0.]);
                            intersect(reference, tape)
                        }
                        Err(e) => Err(e),
                    }
                }
            };
            let mut e = match hit {
                Ok(hit) => hit,
                Err(e)
                    if e.code == "NO_HIT"
                        && probe
                            .as_deref_mut()
                            .is_some_and(|p| p.outside_conic(idx, surface, local, x)) =>
                {
                    return Ok(path)
                }
                // The very first obstruction can also be the first face
                // whose sag crosses its predecessor beyond the clear rim.
                // A stop retry can use that exterior point only after the
                // conic slope bound excludes any forward, in-glass root.
                Err(e)
                    if e.code == "NO_HIT"
                        && probe.is_none()
                        && idx > 0
                        && self.stop.is_some()
                        && surface.default_range
                        && surface.action == Action::Refract
                        && local.d[2].x > 0.
                        && (allow_extension || !ignore) =>
                {
                    super::boundary::exterior_conic(surface, local, x, tape)
                        .ok_or_else(|| e.at("surfaceId", id.as_str()))?
                }
                Err(e) => return Err(e.at("surfaceId", id.as_str())),
            };
            // Replay reads the same signed root from the tape. Never add
            // this auxiliary hit to the optical path or the event history.
            if !ignore && surface.default_range && e.t.x < 0. {
                path.blocked = Some(id.clone());
                return Ok(path);
            }
            if let Some(p) = probe.as_deref_mut() {
                if p.visit(idx, surface, [e.p[0].x, e.p[1].x], x) {
                    return Ok(path);
                }
            }
            if image_path && self.wave.is_some() {
                let dz = f.dir_world(e.p)[2];
                path.phase = path.phase + medium * (excess(e.t, ray.d) + dz - prev);
                prev = dz
            }
            if image_path {
                path.opl = path.opl + e.t * medium * if e.t.x < 0. { -1. } else { 1. };
            }
            if collect && !tape.replay && !tape.numeric_path {
                path.events
                    .push(json!({"surfaceId":id,"local":e.meta(),"oplMm":path.opl.x}))
            }
            if stop == Some(idx) {
                path.xy = Some([e.p[0], e.p[1]]);
                if e.singular.is_some() {
                    path.singular = e.singular;
                }
                return Ok(path);
            }
            if allow_extension && !clipped {
                // Require a strict physical violation on a previous surface.
                // A touch or a failure to find an intersection proves nothing.
                clipped = surface
                    .aperture
                    .as_ref()
                    .is_some_and(|ap| ap.limit(e.p, x) < -surface.range.tol(e.t.x));
            }
            if clipped
                && matches!(target, Some(TraceTarget::StopTangent(_)))
                && surface.default_range
                && surface.action == Action::Refract
            {
                if let Some(ap) = &surface.aperture {
                    let graph = super::shadow::rim_graph(
                        &surface.shape,
                        surface.aim_reference.as_deref(),
                        ap,
                        x,
                    );
                    if let Some((t, p, n)) = super::shadow::tangent_hit(graph, ap, local, &e, x) {
                        (e.t, e.p, e.n) = (t, p, n);
                    }
                }
            }
            if !ignore && self.blocked(idx, target, x, e.p, e.t.x, &mut path) {
                return Ok(path);
            }
            if matches!(target,Some(TraceTarget::Spot(Some(i))) if i==idx) {
                path.xy = Some([e.p[0], e.p[1]]);
                return Ok(path);
            }
            let next = surface.nout.map(|k| x[k]).unwrap_or(medium);
            let outgoing = if let Some(element) = surface.physical.as_ref().and_then(|p|p.diffraction.as_ref()) {
                let (d, phase) = element.deflect(local.d, e.p, e.n, surface.action, medium, next, self.wavelength)
                    .map_err(|err| err.at("surfaceId", id.as_str()))?;
                if image_path {
                    path.phase = path.phase + phase;
                    path.opl = path.opl + phase;
                    path.trans = path.trans * element.coefficient(self.wavelength, element.order).norm_sqr();
                }
                d
            } else {
                exit(local.d, &mut e, surface.action, medium, next)
                    .map_err(|err| err.at("surfaceId", id.as_str()))?
            };
            if let Some(err) = e.singular {
                path.singular = Some(err.at("surfaceId", id.as_str()))
            }
            if image_path {
                path.trans = path.trans * x[surface.trans];
            }
            medium = next;
            ray = Ray {
                o: f.world(e.p),
                d: f.dir_world(outgoing),
            };
            if collect {
                path.tracked.push(Track {
                    t: e.t,
                    p: ray.o,
                    n: f.dir_world(e.n),
                    d: ray.d,
                    opl: path.opl,
                    uv: e.uv,
                })
            }
            if collect && !tape.replay && !tape.numeric_path {
                let event = path.events.last_mut().unwrap();
                event["outgoing"] = json!(values(ray.d));
                event["pointMm"] = json!(values(ray.o));
                event["normal"] = json!(values(f.dir_world(e.n)));
            }
        }
        let r = det.ray(ray);
        if r.d[2].x.abs() <= 1e-12 {
            return Err(
                issue("SINGULAR_DERIVATIVE", "Parallel to detector").at("surfaceId", "detector")
            );
        }
        let t = -r.o[2] / r.d[2];
        if t.x < -1e-10 && !matches!(target, Some(TraceTarget::Power)) {
            return Err(issue("NO_HIT", "Detector behind the last ray").at("surfaceId", "detector"));
        }
        path.xy = Some([r.o[0] + r.d[0] * t, r.o[1] + r.d[1] * t]);
        if image_path && self.wave.is_some() {
            let [a, b] = path.xy.unwrap();
            let dz = det.dir_world([a, b, D::default()])[2];
            path.phase = path.phase + medium * (excess(t, ray.d) + dz - prev)
        }
        if image_path {
            path.opl = path.opl + t * medium;
        }
        path.dir = r.d;
        Ok(path)
    }
}
impl Problem for System {
    fn run<const N: usize>(&self, x: &[D<N>], tape: &mut Tape) -> Result<Output<N>> {
        let l = super::aim::Layout::new(self, x);
        let work =
            if !tape.replay && (self.stop.is_some() || matches!(self.field, Field::Image(..))) {
                x.iter().map(|a| D::<4>::constant(a.x)).collect::<Vec<_>>()
            } else {
                vec![]
            };
        let mut aim = super::aim::Solver::new(self, &work);
        let direction = aim.field(&l, tape)?;
        let r = x[self.radius];
        if r.x <= 0. {
            return Err(issue("INVALID_SAMPLING", "Non-positive radius"));
        }
        let mut clipped = if self.rule.transmitted() {
            Some(super::clipped::build(
                self, x, &l, direction, &work, &aim, tape,
            )?)
        } else {
            None
        };
        tape.reserve_nodes(
            clipped
                .as_ref()
                .map_or_else(|| self.rule.count(), |g| g.nodes.len()),
        )?;
        let mut path =
            |uv: [D<N>; 2], ignore, collect, tape: &mut Tape| -> Result<(Path<N>, Ray<N>)> {
                let ray = aim.launch(&l, direction, uv.map(|a| a * r), tape)?;
                let mut p = self.follow(x, tape, &l.f, l.det, ray, ignore, collect, None, None)?;
                // Equal incident phase lies on a plane perpendicular to a
                // collimated beam, even when the launch plane is tilted.
                if !matches!(self.field, Field::Object(_)) {
                    let shift = dot(sub(ray.o, l.plane.origin), ray.d) * x[self.index];
                    p.opl = p.opl + shift;
                    p.phase = p.phase + shift;
                    for line in &mut p.tracked {
                        line.opl = line.opl + shift
                    }
                    for event in &mut p.events {
                        event["oplMm"] = json!(event["oplMm"].as_f64().unwrap_or(0.) + shift.x)
                    }
                }
                if collect {
                    if let Some(e) = p.events.first_mut() {
                        e["launchMm"] = json!(values(ray.o));
                        e["incident"] = json!(values(ray.d))
                    }
                }
                Ok((p, ray))
            };
        let mut out = Output::new(json!({}));
        let mut chief = None;
        let mut tail = None;
        let mut invalid = clipped.as_ref().and_then(|g| g.singular.clone());
        let mut chief_ray = None;
        if self.chief {
            let (c, ray) = path(
                [D::default(); 2],
                self.geometric,
                self.first_order.is_some() || (self.collect_events && !tape.replay),
                tape,
            )
            .map_err(|e| e.at("rayId", "chief"))?;
            chief = c.xy;
            chief_ray = Some(ray);
            if let Some(e) = &c.singular {
                if self.mode == Reference::Chief || self.wave.is_some() {
                    invalid = Some(e.clone().at("rayId", "chief"))
                }
            }
            if (self.mode == Reference::Chief || self.wave.is_some()) && chief.is_none() {
                return Err(issue(
                    "REFERENCE_UNAVAILABLE",
                    "Chief obscured. Specify geometricChief only if desired",
                )
                .at("rayId", "chief")
                .at("surfaceId", c.blocked.unwrap_or_default()));
            }
            tail = Some(c);
        }
        let medium = self
            .faces
            .iter()
            .rev()
            .find_map(|f| f.nout)
            .unwrap_or(self.index);
        let wave = if let Some(w) = &self.wave {
            Some((
                w,
                w.origin(x, tail.as_ref(), x[medium], self.wavelength)
                    .map_err(|e| e.at("rayId", "chief"))?,
            ))
        } else {
            None
        };
        let mut samples = vec![];
        let mut hits = Vec::with_capacity(self.rule.count());
        let mut rays = vec![];
        let mut boundaries = vec![];
        let rotate = clipped.as_ref().is_some_and(|g| g.rotate);
        let mirror = clipped.as_mut().and_then(|g| g.mirror.take());
        let mut images: Vec<Option<Path<N>>> = (0..mirror.as_ref().map_or(0, |r| r.pairs.len()))
            .map(|_| None)
            .collect();
        let mut first: Option<Path<N>> = None;
        for p in super::clipped::points(self, x, &mut clipped)? {
            let selected = self.selected.contains(&p.id);
            let j = p.id % self.rule.spokes;
            let pair = mirror.as_ref().map_or(j, |r| r.pairs[j]);
            let c = if pair < j {
                images[j]
                    .take()
                    .ok_or_else(|| issue("UNRESOLVED_PUPIL", "Missing paired ray"))?
            } else if rotate && j != 0 {
                first
                    .as_ref()
                    .unwrap()
                    .rotated(std::f64::consts::TAU * (j as f64) / (self.rule.spokes as f64))
            } else {
                let (c, _) = path(
                    p.uv,
                    false,
                    selected || (self.collect_events && !tape.replay),
                    tape,
                )
                .map_err(|e| e.at("rayId", p.id).at("failed", 1))?;
                if rotate {
                    first = Some(c.rotated(0.));
                } else if let Some(r) = &mirror {
                    if pair > j {
                        images[pair] = Some(c.reflected(r.axis));
                    }
                }
                c
            };
            if clipped.is_some() && c.xy.is_none() {
                return Err(issue(
                    "UNRESOLVED_PUPIL",
                    "An integration ray was clipped inside a clear interval. Increase radialScan",
                )
                .at("surfaceId", c.blocked.unwrap_or_default())
                .at("rayId", p.id));
            }
            if let Some(e) = c.singular.clone() {
                let err = e.at("rayId", p.id);
                invalid = Some(err.clone());
                if boundaries.len() < 64 {
                    boundaries.push(err)
                }
            }
            let input = self
                .illumination
                .get(p.id)
                .map_or(p.weight, |k| x[*k] * p.weight);
            if let Some((w, o)) = &wave {
                if c.xy.is_some() {
                    let opd = w.opd(x, &c, o).map_err(|e| e.at("rayId", p.id))?;
                    if selected {
                        out.add(format!("ray.{}.opd", p.id), opd, "waves")
                    }
                    samples.push(super::wave::Data {
                        id: p.id,
                        w: input * c.trans,
                        uv: p.uv,
                        opd,
                    })
                }
            }
            if (self.details || selected) && !tape.replay {
                rays.push(json!({"id":p.id,"uv":p.uv.map(|q|q.x),"role":"integration","weight":p.weight.x,
                    "inputWeight":input.x,"transmission":c.trans.x,"status":if c.xy.is_some(){"OK"}else{"BLOCKED"},
                    "blockedAt":c.blocked,"xyMm":c.xy.map(|a|a.map(|y|y.x)),"oplMm":c.opl.x,"events":c.events}))
            }
            if selected {
                for (i, line) in c.tracked.iter().enumerate() {
                    let prefix = format!("ray.{}.{}", p.id, self.faces[i].shape.id);
                    out.vector(&format!("{prefix}.point"), line.p, "mm");
                    out.vector(&format!("{prefix}.normal"), line.n, "1");
                    out.vector(&format!("{prefix}.outgoing"), line.d, "1");
                    out.add(format!("{prefix}.t"), line.t, "mm");
                    out.add(format!("{prefix}.opticalPath"), line.opl, "mm");
                    if let Some([u, v]) = line.uv {
                        out.add(format!("{prefix}.u"), u, "1");
                        out.add(format!("{prefix}.v"), v, "1")
                    }
                }
                if let Some([a, b]) = c.xy {
                    let id = format!("ray.{}", p.id);
                    out.add(format!("{id}.x"), a, "mm");
                    out.add(format!("{id}.y"), b, "mm");
                    out.add(format!("{id}.opticalPath"), c.opl, "mm");
                    out.vector(&format!("{id}.outgoing"), c.dir, "1");
                }
            }
            hits.push(Hit {
                id: p.id,
                xy: c.xy,
                input,
                transmission: c.trans,
            });
        }
        let mut m = weighted::reduce(&hits, self.mode, chief)?;
        if let Some(g) = &clipped {
            g.record(&mut out, &mut m, r, x[self.inner]);
        } else {
            out.meta = m.details();
        }
        if let Some((w, o)) = &wave {
            w.fit(x, o, &samples, &mut out, self.details && !tape.replay)?
        }
        if aim.report.count > 0 {
            out.meta["aiming"] = aim.report.meta()
        }
        if let Some(s) = &self.stop {
            out.meta["stopSurfaceId"] = json!(self.faces[s.at].shape.id)
        }
        if matches!(self.field, Field::Image(..)) {
            out.vector("fieldDirection", direction, "1")
        }
        if let Some([a, b]) = chief {
            out.add("chief.x", a, "mm");
            out.add("chief.y", b, "mm")
        }
        out.meta["pupilRule"] = json!(self.rule);
        out.meta["pupilRadiusMm"] = json!(r.x);
        out.meta["pointCount"] = json!(hits.len());
        out.meta["auxiliaryCount"] = json!(usize::from(self.chief));
        out.meta["spotReference"] = json!(self.mode);
        out.meta["geometricChief"] = json!(self.geometric);
        out.meta["wavelengthNm"] = json!(self.wavelength);
        if self.details && !self.collect_events {
            out.meta["rayDetail"] = json!("intercepts");
        }
        if !rays.is_empty() {
            out.meta["rays"] = Value::Array(rays)
        }
        if let Some(c) = &tail {
            out.meta["chief"] = json!({"id":"chief","role":"reference","weight":0.,
            "xyMm":c.xy.map(|a|a.map(|y|y.x)),"blockedAt":c.blocked,"oplMm":c.opl.x,"events":c.events})
        }
        if let (Some(angle), Some(ray), Some(c)) = (self.first_order, chief_ray, tail.as_ref()) {
            super::linear::append(self, x, &l, ray, c, angle, &mut out);
        }
        out.active = format!("{:016x}", m.mask);
        out.add("spotRmsUm", m.rms, "um");
        if m.ms.x == 0. {
            out.flag(issue(
                "NONSMOOTH",
                "Zero RMS. The mean square is separately available",
            ))
        }
        out.add("spotMeanSquareUm2", m.ms, "um^2");
        out.add("inputWeight", m.input, "1");
        out.add("passedWeight", m.flux, "1");
        let central = if self.mode == Reference::Centroid {
            m.ms
        } else {
            let mut q = weighted::Sum::default();
            for h in &hits {
                if let Some([a, b]) = h.xy {
                    q.add(h.weight() * ((a - m.centre[0]).sq() + (b - m.centre[1]).sq()) * 1e6)
                }
            }
            q.value() / m.flux
        };
        out.add("centroidMeanSquareUm2", central, "um^2");
        out.add("throughput", m.throughput, "1");
        out.add("centroid.x", m.centre[0], "mm");
        out.add("centroid.y", m.centre[1], "mm");
        out.add(
            "areaMm2",
            r.sq() * (D::constant(1.) - x[self.inner].sq()) * std::f64::consts::PI,
            "mm^2",
        );
        if let Some(g) = &clipped {
            g.mark_columns(&mut out);
        }
        if let Some(e) = invalid {
            let mut affected = vec![];
            // An obscuration or branch change affects aggregate metrics.
            // Independent pupil area and unaffected selected rays remain valid.
            for m in &mut out.rows {
                let id = m.id.split('.').collect::<Vec<_>>();
                let known_bad = |key: &str| {
                    boundaries.iter().chain(std::iter::once(&e)).any(|a| {
                        a.details
                            .get("rayId")
                            .is_some_and(|v| v.as_str() == Some(key) || v.to_string() == key)
                    })
                };
                if matches!(m.id.as_str(), "inputWeight" | "areaMm2")
                    || id[0] == "ray"
                        && !known_bad(id[1])
                        && clipped.as_ref().is_none_or(|g| g.singular.is_none())
                    || (id[0] == "chief" || id[0] == "firstOrder") && !known_bad("chief")
                {
                    continue;
                }
                if m.invalid.is_none() {
                    m.invalid = Some(e.clone());
                    affected.push(m.id.clone())
                }
            }
            out.diagnostics.push(e.at("affected", json!(affected)));
            out.diagnostics.extend(boundaries.into_iter().take(63));
        }
        Ok(out)
    }
}
pub fn api(v: &Value) -> Result<Value> {
    let mut b = Book::default();
    let sys = super::assembly::Prescription::read(&mut b, v)?;
    if v["op"] == "inspectSystem" {
        #[cfg(not(co_light_only))]
        super::optimize::validate(&b, v)?;
        let mut a = sys.inspect();
        a["parameters"] = json!(b.vars);
        a["warnings"] = json!(b.warnings);
        return Ok(a);
    }
    solve(&b, &sys, v)
}
#[cfg(test)]
pub(super) mod tests {
    use super::super::shape::tests::{call, check_gradients, close, metric};
    use super::*;
    #[test]
    fn aligned_frames_preserve_decenter_and_zero_tilt_derivatives() {
        let pose = Placement {
            origin: [0, 1, 2],
            angles: [3, 4, 5],
        };
        let mut x = [D::<1>::default(); 6];
        x[1] = D::seed(1., 0);
        let frame = pose.frame(&x);
        assert!(frame.aligned);
        let p = [2., 3., 4.].map(D::constant);
        let local = frame.local(p);
        assert_eq!(values(local), [2., 2., 4.]);
        assert_eq!(local[1].d, [-1.]);
        x[5] = D::seed(0., 0);
        let frame = pose.frame(&x);
        assert!(!frame.aligned);
        assert_eq!(frame.dir_local(p)[0].d, [3.]);
        assert_eq!(frame.dir_world(p)[0].d, [-3.]);
        let round_trip = frame.world(frame.local(p));
        assert_eq!(values(round_trip), [2., 3., 4.]);
        assert!(round_trip.iter().all(|v| v.d == [0.]));
    }

    pub fn e1() -> Value {
        serde_json::from_str(include_str!("../../tests/fixtures/surface-e1.json")).unwrap()
    }
    #[test]
    fn exterior_sag_crossing_is_not_a_negative_optical_path() {
        // A 5 mm radius sphere crosses z = -0.8 at r = sqrt(7.36).
        // Its 2 mm clear opening is entirely downstream of the launch plane.
        let mut v = e1();
        v["originZMm"] = json!(-0.8);
        v["surfaces"][0] = json!({
            "surfaceId":"S1","aperture":{"outerRadiusMm":2.0},
            "shape":{"version":1,"kind":"graph","base":{"kind":"conic","c":-0.2,"k":0}}
        });
        v["pupilRule"]["boundary"] = json!("transmitted");
        v["gradient"] = json!({"mode":"adRequired","variables":["S1.outerRadius","pupil.radius"]});
        let a = call(&v);
        assert!(
            a["pupilBoundary"]["outsideExtensionProbes"]
                .as_u64()
                .unwrap()
                > 0
        );
        close(&a["throughput"], 0.25, 1e-12);
        let row = metric(&a, "throughput");
        close(&row["derivatives"][0], 0.25, 1e-11);
        close(&row["derivatives"][1], -0.125, 1e-11);
        v["originZMm"] = json!(-4.);
        let b = call(&v);
        assert!(b["pupilBoundary"].get("outsideExtensionProbes").is_none());
        close(&b["spotRmsUm"], a["spotRmsUm"].as_f64().unwrap(), 1e-9);

        // A backwards intersection INSIDE the glass is a genuine failure.
        v["originZMm"] = json!(-0.8);
        v["surfaces"][0]["aperture"]["outerRadiusMm"] = json!(3.2);
        assert_eq!(super::super::execute(&v)["error"]["code"], "NO_HIT");
        // An explicit trace range, deformations and normal fixed sampling
        // cannot silently adopt this boundary-probe-only exception.
        v["surfaces"][0]["aperture"]["outerRadiusMm"] = json!(2.);
        v["surfaces"][0]["range"] = json!([0.01, 10.]);
        assert_eq!(super::super::execute(&v)["error"]["code"], "NO_HIT");
        v["surfaces"][0].as_object_mut().unwrap().remove("range");
        v["surfaces"][0]["shape"]["deformations"] =
            json!([{"id":"a","kind":"radial","terms":[{"p":4,"a":1e-6}]}]);
        assert_eq!(super::super::execute(&v)["error"]["code"], "NO_HIT");
        v["surfaces"][0]["shape"]["deformations"] = json!([]);
        v["pupilRule"]["boundary"] = json!("fixed");
        assert_eq!(super::super::execute(&v)["error"]["code"], "NO_HIT");
    }
    #[test]
    fn selected_intermediate_derivatives() {
        let mut v = e1();
        v["traceRayIds"] = json!([2]);
        v["field"] = json!({"kind":"parallel","direction":[0.01,0.02,1.]});
        check_gradients(
            &mut v,
            vec!["S1.base.c".into(), "field.direction.y".into()],
            vec![0.01, 0.01],
            &[
                "ray.2.S1.point.z",
                "ray.2.S1.normal.x",
                "ray.2.S1.outgoing.z",
                "ray.2.S1.opticalPath",
                "ray.2.x",
            ],
        );
        v["surfaces"][0]["shape"]["base"] =
            json!({"kind":"legacyToric","cx":0.01,"cy":0.01,"k":0.});
        v["op"] = json!("evalXY");
        v["shape"] = v["surfaces"][0]["shape"].clone();
        v["x"] = json!(10.);
        v["y"] = json!(10.);
        v["surfaceId"] = json!("S1");
        v["gradient"] = json!({"mode":"adRequired","variables":["S1.base.cx"]});
        close(&metric(&call(&v), "z")["value"], 1.4025125786760092, 1e-12);
        v["shape"]["deformations"] = json!([]);
        close(&metric(&call(&v), "z")["value"], 1.0025125786760092, 1e-12)
    }
    #[test]
    fn compact_intercepts_keep_all_points_and_selected_derivatives() {
        let mut v = e1();
        v["returnRays"] = json!(true);
        v["traceRayIds"] = json!([2]);
        let full = call(&v);
        v["rayDetail"] = json!("intercepts");
        let c = call(&v);
        assert_eq!(c["rows"], full["rows"]);
        assert_eq!(c["rayDetail"], "intercepts");
        assert_eq!(c["rays"].as_array().unwrap().len(), 48);
        for i in 0..48 {
            assert_eq!(c["rays"][i]["xyMm"], full["rays"][i]["xyMm"]);
            assert_eq!(
                c["rays"][i]["events"].as_array().unwrap().len(),
                usize::from(i == 2)
            );
        }
    }

    #[test]
    fn e1_spot() {
        let r = &super::super::tests::cases()["refractedSpot"];
        let mut v = e1();
        v["returnRays"] = json!(true);
        let a = call(&v);
        assert_eq!(a["passed"], 48);
        assert_eq!(a["auxiliaryCount"], 1);
        assert_eq!(a["rays"][0]["events"].as_array().unwrap().len(), 1);
        close(&a["spotRmsUm"], r["rmsUm"].as_f64().unwrap(), 1e-6);
        let m = metric(&a, "spotRmsUm");
        println!("E1 {m}");
        for (i, k) in ["dRmsUm_dc", "dRmsUm_dA4"].iter().enumerate() {
            let expected = r[k].as_f64().unwrap();
            close(&m["derivatives"][i], expected, 1e-6 * expected.abs())
        }
        v["returnRays"] = json!(false);
        check_gradients(
            &mut v,
            vec![
                "S1.base.c".into(),
                "S1.a.radial.4".into(),
                "S1.nOut".into(),
                "pupil.radius".into(),
            ],
            vec![0.01, 0.00001, 1., 1.],
            &["spotRmsUm", "spotMeanSquareUm2", "areaMm2"],
        );
    }
}
