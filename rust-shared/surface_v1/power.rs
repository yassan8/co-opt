//! Refractive power profiles on a specified physical surface, in dioptres.
//! Units, restrictions and derivations: documentation/architecture/zone-power.md.
//! Never use the image plane, entrance radius or design field as a proxy
//! for the requested lens height. No clinical IOL power convention is implied.
use super::{
    aim::{Layout, Solver},
    basis::Basis,
    design::{finite, invalid, number, solve, Book, Key, Output, Problem, Tape},
    forward::Dual as D,
    intersect::Action,
    issue, pupil,
    shape::{Base, Component, Shape},
    train::{System, TraceTarget},
    Result,
};
use serde_json::{json, Value};

fn rotational(shape: &Shape) -> bool {
    matches!(
        shape.base,
        Base::Plane | Base::Conic { .. } | Base::MultiZone(_)
    ) && shape.comps.iter().all(|d| match d {
        Component::Radial(terms) => terms.iter().all(|(order, _)| *order >= 2),
        Component::Basis(Basis::Qcon(..)) => true,
        Component::Basis(Basis::Forbes(_, _, terms) | Basis::Zernike(_, terms)) => {
            terms.iter().all(|t| t.1 == 0)
        }
        _ => false,
    })
}

#[derive(Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    Surface,
    System,
    Lens,       // isolated two-surface lens, traced to its back vertex
    Equivalent, // Gaussian equivalent power, principal plane convention
    Image,      // vergence corresponding to the image location
    Defocus,    // image vergence minus paraxial back vertex power
}
impl Mode {
    fn scalar(self) -> bool {
        matches!(self, Mode::Equivalent | Mode::Image | Mode::Defocus)
    }
    fn image(self) -> bool {
        matches!(self, Mode::Image | Mode::Defocus)
    }
    fn isolated(self) -> bool {
        matches!(self, Mode::Lens | Mode::Equivalent)
    }
}

// Evaluate every smooth radial interval independently. Keep a single actual
// power for the limit table, and optionally the full signed model for SQP.
// This is intentionally independent of pupil quadrature and of plot density.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PointTarget {
    target_dptr: f64,
    relation: String,
    #[serde(default)]
    include_samples: bool,
}

impl PointTarget {
    fn read(v: &Value) -> Result<Self> {
        let request: Self = serde_json::from_value(v["pointTarget"].clone())
            .map_err(|_| invalid("Specify pointTarget with finite targetDptr and relation"))?;
        if !request.target_dptr.is_finite()
            || !matches!(request.relation.as_str(), "=" | "<=" | ">=")
            || ["profileSamples", "fit", "rings"]
                .iter()
                .any(|key| v.get(key).is_some())
        {
            return Err(invalid(
                "Use =, <= or >= for a point target separately from a plot, fit or quadrature",
            ));
        }
        Ok(request)
    }

    fn evaluate<const N: usize>(
        &self,
        out: &mut Output<N>,
        limits: &[D<N>],
        joins: &[f64],
        mut sample: impl FnMut(D<N>) -> Result<D<N>>,
    ) -> Result<()> {
        const STEPS: usize = 64;
        let mut worst = D::default();
        let mut worst_radius = 0.;
        let mut largest = f64::NEG_INFINITY;
        let mut min = f64::INFINITY;
        let mut max = f64::NEG_INFINITY;
        let mut heights = Vec::new();
        let mut points = Vec::new();
        for interval in limits.windows(2) {
            let (left, right) = (interval[0], interval[1]);
            let span = right - left;
            if span.x <= 0. {
                return Err(invalid("Zone width is below numeric resolution"));
            }
            for i in 0..=STEPS {
                // Take one-sided values on both sides of a physical join. A
                // moving endpoint retains its derivative. The rim and axis
                // themselves belong to the lens and are checked exactly.
                let inset = |r: D<N>| {
                    let eps = if r.x > 1. {
                        r * 1e-8
                    } else {
                        D::constant(1e-8)
                    };
                    if eps.x < span.x * 1e-5 {
                        eps
                    } else {
                        span * 1e-5
                    }
                };
                let r = match i {
                    0 if joins.contains(&left.x) => left + inset(left),
                    STEPS if joins.contains(&right.x) => right - inset(right),
                    0 => left,
                    STEPS => right,
                    _ => left + span * (i as f64 / STEPS as f64),
                };
                if (joins.contains(&r.x) && (i == 0 || i == STEPS))
                    || (i > 0 && i < STEPS && (r.x <= left.x || r.x >= right.x))
                {
                    return Err(invalid("Cannot resolve a one-sided zone sample"));
                }
                let power = sample(r).map_err(|e| e.at("radiusMm", r.x))?;
                let delta = power.x - self.target_dptr;
                let violation = match self.relation.as_str() {
                    "<=" => delta,
                    ">=" => -delta,
                    _ => delta.abs(),
                };
                if violation > largest {
                    largest = violation;
                    worst_radius = r.x;
                    worst = power;
                }
                min = min.min(power.x);
                max = max.max(power.x);
                if self.include_samples {
                    heights.push(r.x);
                    points.push(power);
                }
            }
        }
        out.meta["measure"] = json!("pointwise");
        out.meta["targetDptr"] = json!(self.target_dptr);
        out.meta["relation"] = json!(self.relation);
        out.meta["samples"] = json!((limits.len() - 1) * (STEPS + 1));
        out.meta["worstRadiusMm"] = json!(worst_radius);
        out.meta["minDptr"] = json!(min);
        out.meta["maxDptr"] = json!(max);
        out.add("zoneDptr", worst, "D");
        if self.include_samples {
            out.meta["radiiMm"] = json!(heights);
            for (i, power) in points.into_iter().enumerate() {
                out.add(format!("powerDptr.{i}"), power, "D");
            }
        }
        Ok(())
    }
}

struct ZonePower {
    mode: Mode,
    original_index: usize,
    sys: System,
    surface: usize,
    last: usize,
    whole: bool,
    delta: bool,
    low: f64,
    high: f64,
    low_key: Option<Key>,
    high_key: Option<Key>,
    nodes: Vec<(f64, f64)>,
    profile: usize,
    point_target: Option<PointTarget>,
}
impl ZonePower {
    fn read(v: &Value, b: &mut Book) -> Result<Self> {
        let surfaces = v["surfaces"]
            .as_array()
            .filter(|s| (1..=256).contains(&s.len()))
            .ok_or_else(|| invalid("Expected a sequential prescription"))?;
        let mode: Mode = serde_json::from_value(v["powerMode"].clone())
            .map_err(|_| invalid("Unknown powerMode"))?;
        if mode.scalar()
            && [
                "zoneId",
                "innerMm",
                "outerMm",
                "powerReference",
                "profileSamples",
                "pointTarget",
                "rings",
                "fit",
                "launchZMm",
            ]
            .iter()
            .any(|key| v.get(key).is_some())
        {
            return Err(invalid(
                "Scalar powers have no zone, quadrature or fit parameters",
            ));
        }
        let original_index = if mode.image() {
            if v.get("surfaceId").is_some() || v.get("surfaceIndex").is_some() {
                return Err(invalid("Image power uses the last refracting vertex"));
            }
            Some(0)
        } else if let Some(id) = v.get("surfaceId") {
            surfaces.iter().position(|s| s["surfaceId"] == *id)
        } else {
            v["surfaceIndex"]
                .as_u64()
                .filter(|i| *i > 0 && *i <= surfaces.len() as u64)
                .map(|i| i as usize - 1)
        }
        .ok_or_else(|| {
            invalid("Select an intermediate surface by its ID or 1-based surfaceIndex")
        })?;
        let whole = mode != Mode::Surface;
        let mut index = number(v, "nIn", 1.)?;
        // Use the actual incident and exit media. Optical elements elsewhere
        // in the prescription cannot contribute to the isolated lens power.
        let (surfaces, surface) = if mode.isolated() {
            let pair = surfaces
                .get(original_index..original_index + 2)
                .ok_or_else(|| invalid("Select the front surface of a two-surface lens"))?;
            if let Some(n) = surfaces[..original_index]
                .iter()
                .rev()
                .find_map(|s| s.get("nOut"))
            {
                index = finite(n, "incident index")?;
            }
            let glass = finite(&pair[0]["nOut"], "lens index")?;
            let out = finite(&pair[1]["nOut"], "exit index")?;
            if glass == index || glass == out || (glass == 1. && index > 1. && out > 1.) {
                return Err(invalid(
                    "Choose a lens bounded by two refracting surfaces, not an air gap",
                ));
            }
            (pair, 0)
        } else {
            (&surfaces[..], original_index)
        };
        let delta = match v.get("powerReference") {
            None => false,
            Some(t) if t == "absolute" => false,
            Some(t) if t == "paraxial" => true,
            _ => return Err(invalid("powerReference must be absolute or paraxial")),
        };
        let limit = surfaces[surface]["aperture"]["outerRadiusMm"].as_f64();
        let mut zone_index = None;
        let (low, high) = if mode.scalar() {
            (0., limit.unwrap_or(1.))
        } else if let Some(id) = v.get("zoneId") {
            if !id.is_string() || v.get("innerMm").is_some() || v.get("outerMm").is_some() {
                return Err(invalid(
                    "Choose a zone ID or a fixed radius interval, never both",
                ));
            }
            let list = surfaces[surface]["shape"]["base"]["zones"]
                .as_array()
                .ok_or_else(|| invalid("A bound interval requires a multi-zone surface"))?;
            let i = list
                .iter()
                .position(|z| z["id"] == *id)
                .ok_or_else(|| invalid("Missing zone ID on the selected surface"))?;
            zone_index = Some(i);
            (
                finite(&list[i]["innerMm"], "innerMm")?,
                list.get(i + 1)
                    .map(|z| finite(&z["innerMm"], "innerMm"))
                    .transpose()?
                    .or(limit)
                    .ok_or_else(|| invalid("Missing aperture for the outer zone"))?,
            )
        } else {
            (
                number(v, "innerMm", 0.)?,
                number(v, "outerMm", limit.unwrap_or(0.))?,
            )
        };
        if low < 0.
            || low >= high
            || !(high * high).is_finite()
            || limit.is_some_and(|r| high > r + 1e-10)
        {
            return Err(invalid(
                "Set 0 ≤ inner radius < outer radius ≤ clear radius (mm)",
            ));
        }
        let samples = |key: &str, default: u64, min: u64, max: u64| -> Result<usize> {
            v.get(key)
                .map_or(Some(default), Value::as_u64)
                .filter(|&n| n >= min && n <= max)
                .map(|n| n as usize)
                .ok_or_else(|| invalid(format!("Invalid {key}")))
        };
        let profile = if v.get("profileSamples").is_some() {
            samples("profileSamples", 0, 3, 2049)?
        } else {
            0
        };
        let n = samples("rings", 12, 1, 64)?;
        let mut q = json!({"wavelengthNm":v["wavelengthNm"],"nIn":index,
            "originZMm":-(high*4.).max(50.),"surfaces":surfaces,
            "pupilRadiusMm":high,"stopSurfaceId":surfaces[surface]["surfaceId"],"stopCenterMm":[0.,0.],
            "pupilRule":{"version":1,"kind":"gaussDisk","rings":1,"domain":"stop","illumination":"uniform","normalization":"mean"}
        });
        if mode.image() {
            for k in ["detectorPose", "detectorZMm"] {
                if let Some(plane) = v.get(k) {
                    q[k] = plane.clone();
                }
            }
            if surfaces.last().unwrap().get("gapMm").is_none()
                && q.get("detectorZMm").is_none()
                && q.get("detectorPose").is_none()
            {
                return Err(invalid("Specify an image plane"));
            }
        }
        if let Some(z) = v.get("launchZMm") {
            q["originZMm"] = json!(finite(z, "launchZMm")?);
        }
        let sys = System::read(b, &q)?;
        if mode.image()
            && sys.detector.origin[..2]
                .iter()
                .chain(sys.detector.angles.iter())
                .any(|&k| b.vars[k].value != 0.)
        {
            return Err(issue(
                "UNSUPPORTED_POWER_GEOMETRY",
                "Choose an axial image plane",
            ));
        }
        let mut last = None;
        let mut previous = sys.index;
        for (i, f) in sys.faces.iter().enumerate() {
            if (whole || surface == i)
                && (!rotational(&f.shape)
                    || f.action == Action::Reflect
                    || f.aperture.as_ref().is_some_and(|a| a.center != [0.; 2])
                    || (whole
                        && f.pose.origin[..2]
                            .iter()
                            .chain(f.pose.angles[..].iter())
                            .any(|&k| b.vars[k].value != 0.)))
            {
                return Err(issue(
                    "UNSUPPORTED_POWER_GEOMETRY",
                    "Choose centered rotationally symmetric refracting surfaces",
                )
                .at("surfaceId", f.shape.id.as_str()));
            }
            if let Some(k) = f.nout {
                if b.vars[k].value != b.vars[previous].value {
                    last = Some(i)
                }
                previous = k;
            }
        }
        if !whole && sys.faces[surface].nout.is_none() {
            return Err(invalid("Surface power requires a refractive interface"));
        }
        let last = if whole {
            last.ok_or_else(|| invalid("No refracting interface in the system"))?
        } else {
            surface
        };
        let face = &sys.faces[surface];
        let outer = face.aperture.as_ref().map(|a| a.outer);
        let (low_key, high_key) = if let Some(i) = zone_index {
            let Base::MultiZone(p) = &face.shape.base else {
                return Err(invalid("Expected zones"));
            };
            (
                p.0[i].boundary,
                p.0.get(i + 1).and_then(|z| z.boundary).or(outer),
            )
        } else {
            (
                None,
                if v.get("outerMm").is_none() {
                    outer
                } else {
                    None
                },
            )
        };
        Ok(Self {
            sys,
            mode,
            original_index,
            surface,
            last,
            whole,
            delta,
            low,
            high,
            low_key,
            high_key,
            nodes: pupil::nodes(n)?.to_vec(),
            profile,
            point_target: v
                .get("pointTarget")
                .map(|_| PointTarget::read(v))
                .transpose()?,
        })
    }
    fn incident(&self) -> Key {
        self.sys.faces[..self.surface]
            .iter()
            .rev()
            .find_map(|f| f.nout)
            .unwrap_or(self.sys.index)
    }
    fn single<const N: usize>(&self, x: &[D<N>], r: D<N>) -> Result<D<N>> {
        let f = &self.sys.faces[self.surface];
        let z = f.shape.spatial(D::default(), r, x)?;
        // Sagittal normal curvature z'/(r sqrt(1+z'^2)). Exactly 1/R
        // on a sphere. Use the Hessian limit at the vertex.
        let curvature = if r.x == 0. {
            z.yy
        } else {
            z.y / (z.y.sq() + 1.).sqrt() / r
        };
        let n = f
            .nout
            .ok_or_else(|| invalid("Surface power requires a refractive interface"))?;
        Ok(curvature * (x[n] - x[self.incident()]) * 1000.)
    }
    // [h, n*u] for a unit-height incident axial parallel ray.
    fn transfer<const N: usize>(&self, x: &[D<N>], l: &Layout<N>) -> Result<[D<N>; 4]> {
        let (mut h, mut a, mut n) = (D::constant(1.), D::default(), x[self.sys.index]);
        let mut prev = D::default();
        for (i, f) in self.sys.faces.iter().enumerate().take(self.last + 1) {
            let z = f.shape.spatial(D::default(), D::default(), x)?;
            let v = l.f[i].origin[2] + z.v;
            h = h + (v - prev) * a / n;
            if let Some(k) = f.nout {
                a = a - (x[k] - n) * z.yy * h;
                n = x[k];
            }
            prev = v;
        }
        Ok([h, a, n, prev])
    }
    fn paraxial<const N: usize>(&self, x: &[D<N>], l: &Layout<N>) -> Result<D<N>> {
        if !self.whole {
            return self.single(x, D::default());
        }
        let [h, a, _, _] = self.transfer(x, l)?;
        if h.x.abs() < 1e-12 {
            return Err(issue("SINGULAR_POWER", "Paraxial focus on the back vertex"));
        }
        Ok(-a * 1000. / h)
    }
    fn scalar<const N: usize>(&self, x: &[D<N>], l: &Layout<N>) -> Result<Output<N>> {
        let [h, a, n, v] = self.transfer(x, l)?;
        let mut out = Output::new(json!({
            "powerMode":self.mode,"wavelengthNm": self.sys.wavelength,
            "referenceSurfaceId":self.sys.faces[self.last].shape.id, "unit":"D",
            "indexBefore":x[self.sys.index].x,"indexAfter":n.x
        }));
        if self.mode == Mode::Equivalent {
            out.meta["surfaceId"] = json!(self.sys.faces[0].shape.id);
            out.meta["surfaceIndex"] = json!(self.original_index + 1);
            out.add("equivalentDptr", -a * 1000., "D");
        } else {
            let distance = l.det.origin[2] - v;
            if distance.x.abs() < 1e-12 {
                return Err(issue("SINGULAR_POWER", "Image lies on the back vertex"));
            }
            let plane = n * 1000. / distance;
            out.meta["distanceMm"] = json!(distance.x);
            if self.mode == Mode::Image {
                out.add("imageDptr", plane, "D");
            } else {
                if h.x.abs() < 1e-12 || a.x.abs() < 1e-14 {
                    return Err(issue(
                        "SINGULAR_POWER",
                        "Defocus needs a finite paraxial back focus",
                    ));
                }
                let paraxial = -a * 1000. / h;
                out.meta["paraxialDptr"] = json!(paraxial.x);
                out.meta["imageDptr"] = json!(plane.x);
                out.add("defocusDptr", plane - paraxial, "D");
            }
        }
        Ok(out)
    }
    fn at<const N: usize>(
        &self,
        x: &[D<N>],
        l: &Layout<N>,
        solver: &mut Solver,
        tape: &mut Tape,
        r: D<N>,
    ) -> Result<D<N>> {
        if let Some(a) = &self.sys.faces[self.surface].aperture {
            if r.x < x[a.inner].x - 1e-10 || r.x > x[a.outer].x + 1e-10 {
                return Err(issue("BLOCKED_RAY", "Outside clear zone"));
            }
        }
        if !self.whole {
            return self.single(x, r);
        }
        let zero = D::default();
        let direction = [zero, zero, D::constant(1.)];
        let target = [zero, r];
        // At the first face the desired collimated launch is known exactly.
        let ray = if self.surface == 0 {
            l.ray(target, direction)?
        } else {
            solver.launch(l, direction, target, tape)?
        };
        let end = &self.sys.faces[self.last];
        let mut vertex = l.f[self.last];
        vertex.origin[2] = vertex.origin[2] + end.shape.spatial(zero, zero, x)?.v;
        let path = self.sys.follow(
            x,
            tape,
            &l.f,
            vertex,
            ray,
            false,
            false,
            Some(TraceTarget::Power),
            None,
        )?;
        if let Some(id) = path.blocked {
            return Err(
                issue("BLOCKED_RAY", "Zone not transmitted by this aperture").at("surfaceId", id),
            );
        }
        if path.trans.x <= 0. {
            return Err(issue("BLOCKED_RAY", "Zero transmission"));
        }
        let h = path.xy.ok_or_else(|| invalid("Missing emergent ray"))?[1];
        if h.x.abs() <= 1e-12 || path.dir[2].x <= 1e-12 {
            return Err(issue(
                "SINGULAR_POWER",
                "Ray intercept on the back vertex or not forward",
            ));
        }
        let n = x[end.nout.unwrap()];
        Ok(-n * path.dir[1] * 1000. / (path.dir[2] * h))
    }
}
impl Problem for ZonePower {
    fn run<const N: usize>(&self, x: &[D<N>], tape: &mut Tape) -> Result<Output<N>> {
        let layout = Layout::new(&self.sys, x);
        if self.mode.isolated() {
            let vertex = |i: usize| -> Result<D<N>> {
                Ok(layout.f[i].origin[2]
                    + self.sys.faces[i]
                        .shape
                        .spatial(D::default(), D::default(), x)?
                        .v)
            };
            if vertex(1)?.x <= vertex(0)?.x {
                return Err(invalid(
                    "The isolated lens requires positive center thickness",
                ));
            }
        }
        if self.mode.scalar() {
            return self.scalar(x, &layout);
        }
        let work = if !tape.replay && self.whole && self.surface != 0 {
            x.iter().map(|v| D::<4>::constant(v.x)).collect::<Vec<_>>()
        } else {
            vec![]
        };
        let mut solver = Solver::new(&self.sys, &work);
        let axis = self.paraxial(x, &layout)?;
        if !axis.x.is_finite() {
            return Err(invalid("No finite paraxial power"));
        }
        let target = &self.sys.faces[self.surface];
        let low = self.low_key.map_or_else(|| D::constant(self.low), |k| x[k]);
        let high = self
            .high_key
            .map_or_else(|| D::constant(self.high), |k| x[k]);
        let mut joins = Vec::new();
        let mut boundaries = Vec::new();
        if let Base::MultiZone(p) = &target.shape.base {
            for k in p.0.iter().filter_map(|z| z.boundary) {
                let r = x[k];
                boundaries.push(r.x);
                if r.x > low.x && r.x < high.x {
                    joins.push(r);
                } else if ((r.x == low.x && self.low_key != Some(k))
                    || (r.x == high.x && self.high_key != Some(k)))
                    && r.d.iter().any(|&d| d != 0.)
                {
                    return Err(issue(
                        "NONSMOOTH_ZONE_LIMIT",
                        "Moving join on a fixed integration limit. Bind the interval to a zone ID.",
                    ));
                }
            }
        }
        let mut out = Output::new(json!({
            "surfaceId":target.shape.id,"surfaceIndex":self.original_index+1,
            "powerMode":self.mode,
            "powerReference":if self.delta{"paraxial"}else{"absolute"},
            "referenceSurfaceId":self.sys.faces[self.last].shape.id,
            "indexBefore":x[self.incident()].x,
            "indexAfter":x[target.nout.unwrap_or(self.incident())].x,
            "innerMm":low.x,"outerMm":high.x,"joinsMm":joins.iter().map(|r| r.x).collect::<Vec<_>>(),
            "wavelengthNm":self.sys.wavelength,"paraxialDptr":axis.x,
            "unit":"D","measure":"area"
        }));
        let mut sample = |r: D<N>| -> Result<D<N>> {
            let p = if r.x == 0. {
                if target.aperture.as_ref().is_some_and(|a| x[a.inner].x > 0.)
                    || (self.whole
                        && self
                            .sys
                            .faces
                            .iter()
                            .any(|f| f.aperture.as_ref().is_some_and(|a| x[a.inner].x > 0.)))
                {
                    return Err(issue("BLOCKED_RAY", "Central obscuration"));
                }
                axis
            } else {
                self.at(x, &layout, &mut solver, tape, r)?
            };
            if !p.x.is_finite() {
                return Err(issue("SINGULAR_POWER", "Non-finite power"));
            }
            Ok(if self.delta { p - axis } else { p })
        };
        if let Some(goal) = &self.point_target {
            let mut limits = Vec::with_capacity(joins.len() + 2);
            limits.push(low);
            limits.extend_from_slice(&joins);
            limits.push(high);
            goal.evaluate(&mut out, &limits, &boundaries, sample)?;
        } else if self.profile > 0 {
            // A chart may show gaps. Never draw a line through an obscuration
            // or interpolate a slope jump at a zone edge.
            let width = self.high - self.low;
            let mut radii = (0..self.profile)
                .map(|i| self.low + width * i as f64 / (self.profile - 1) as f64)
                .collect::<Vec<_>>();
            for j in joins.iter().map(|r| r.x) {
                let epsilon = 1e-8 * j.max(1.);
                radii.retain(|r| (r - j).abs() > epsilon);
                radii.push((j - epsilon).max(self.low));
                radii.push((j + epsilon).min(self.high));
            }
            // Restrict a plot of just one zone to its own two one-sided
            // limits, like a point target. Avoid mixing in the next zone.
            for r in &mut radii {
                if boundaries.contains(r) {
                    let step = (r.max(1.) * 1e-8).min(width * 1e-5);
                    if *r == self.low {
                        *r += step;
                    } else if *r == self.high {
                        *r -= step;
                    }
                }
            }
            radii.sort_by(f64::total_cmp);
            radii.dedup();
            let mut points = Vec::new();
            let mut valid = 0;
            for r in radii {
                match sample(D::constant(r)) {
                    Ok(p) => {
                        valid += 1;
                        points.push(json!({"radiusMm":r,"powerDptr":p.x}))
                    }
                    Err(e) => points.push(json!({"radiusMm":r,"powerDptr":null,"issue":e})),
                }
            }
            if valid == 0 {
                return Err(issue(
                    "NO_VALID_RAYS",
                    "No power samples within the selected zone",
                ));
            }
            out.meta["points"] = Value::Array(points);
            out.meta["validSamples"] = json!(valid);
        } else {
            if target
                .aperture
                .as_ref()
                .is_some_and(|a| low.x < x[a.inner].x)
            {
                return Err(issue(
                    "BLOCKED_RAY",
                    "The zone overlaps a central obscuration",
                ));
            }
            // Integrate in r². Both launch locations and normalised areas
            // carry the derivative of each moving physical join.
            let mut left = low.sq();
            let area = high.sq() - left;
            let mut values = Vec::with_capacity(self.nodes.len() * (joins.len() + 1));
            let mut mean = D::default();
            for radius in joins.iter().copied().chain([high]) {
                let right = radius.sq();
                let span = right - left;
                if span.x <= 0. {
                    return Err(invalid("Zone width is below numeric resolution"));
                }
                for &(u, w) in &self.nodes {
                    let r = (left + span * u).sqrt();
                    let weight = span * w / area;
                    let v = sample(r).map_err(|e| e.at("radiusMm", r.x))?;
                    mean = mean + v * weight;
                    values.push((v, weight));
                }
                left = right;
            }
            out.meta["samples"] = json!(values.len());
            let variance = values
                .into_iter()
                .fold(D::default(), |sum, (v, w)| sum + (v - mean).sq() * w);
            let spread = if variance.x < 1e-26 {
                D::default()
            } else {
                variance.sqrt()
            };
            out.add("meanDptr", mean, "D");
            out.add("spreadDptr", spread, "D");
            out.add("paraxialDptr", axis, "D");
        }
        Ok(out)
    }
}

// Adjust only the selected zone curvature, on a private copy. The caller
// explicitly applies the answer. Infeasible targets never overwrite the lens.
fn fit(p: &ZonePower, b: &Book, fit: &Value) -> Result<Value> {
    let goal = finite(&fit["targetDptr"], "targetDptr")?;
    let f = &p.sys.faces[p.surface];
    let Base::MultiZone(ref zones) = f.shape.base else {
        return Err(invalid("Select a multi-zone asphere"));
    };
    let i = zones
        .0
        .iter()
        .rposition(|z| p.low >= z.inner)
        .ok_or_else(|| invalid("Missing zone"))?;
    if zones.0.get(i + 1).is_some_and(|z| p.high > z.inner) {
        return Err(invalid("Choose an interval inside one zone"));
    }
    let k = zones.0[i].c;
    let mut v = b.values::<0>();
    let mut c = v[k].x;
    let check = |value: f64| -> Result<()> {
        let outer = zones
            .0
            .get(i + 1)
            .map(|z| z.inner)
            .or_else(|| f.aperture.as_ref().map(|a| b.vars[a.outer].value))
            .unwrap_or(p.high);
        if !value.is_finite() || !zones.0[i].real_to(value, outer, b) {
            return Err(invalid("Curvature is outside the domain"));
        }
        Ok(())
    };
    for iteration in 0..=16 {
        let mut tape = Tape::default();
        let value = p.run(&v, &mut tape)?;
        let achieved = value.rows[0].v.x;
        if (achieved - goal).abs() < 1e-8 {
            return Ok(
                json!({"curvature":c,"meanDptr":achieved,"targetDptr":goal,"iterations":iteration,
                "spreadDptr":value.rows[1].v.x,"variableId":b.vars[k].id,"powerMode":value.meta["powerMode"],
                "powerReference":value.meta["powerReference"],"unit":"D"}),
            );
        }
        let mut seeded = v.iter().map(|q| D::<1>::constant(q.x)).collect::<Vec<_>>();
        seeded[k] = D::seed(c, 0);
        tape.rewind();
        let slope = p.run(&seeded, &mut tape)?.rows[0].v.d[0];
        if !slope.is_finite() || slope.abs() < 1e-10 {
            return Err(issue(
                "SINGULAR_POWER",
                "The selected curvature cannot control this power",
            ));
        }
        let mut next = None;
        for cut in 0..14 {
            let trial = c + (goal - achieved) / slope * 0.5_f64.powi(cut);
            if check(trial).is_err() {
                continue;
            }
            let mut temp = v.clone();
            temp[k].x = trial;
            if let Ok(candidate) = p.run(&temp, &mut Tape::values()) {
                if (candidate.rows[0].v.x - goal).abs() < (achieved - goal).abs() {
                    next = Some(trial);
                    break;
                }
            }
        }
        c = next.ok_or_else(|| {
            issue(
                "POWER_TARGET_UNREACHABLE",
                "Could not reduce the zone power error",
            )
        })?;
        v[k].x = c;
    }
    Err(issue(
        "POWER_TARGET_UNREACHABLE",
        "Zone power target did not converge",
    ))
}

pub(super) fn api(v: &Value) -> Result<Value> {
    let mut book = Book::default();
    let power = ZonePower::read(v, &mut book)?;
    if power.profile > 0
        && (v.get("fit").is_some() || v["gradient"].get("mode").is_some_and(|m| m != "valueOnly"))
    {
        return Err(invalid(
            "Request profile samples separately from gradients and fitting",
        ));
    }
    if let Some(target) = v.get("fit") {
        return fit(&power, &book, target);
    }
    solve(&book, &power, v)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn lens() -> Value {
        let z = |id: &str, r: f64, c: f64| json!({"id":id,"innerMm":r,"c":c,"k":0.,"a2":0.,"a4":0.,"a6":0.,"a8":0.,"a10":0.,"a12":0.});
        json!({"version":1,"op":"zonePower","wavelengthNm":550.,"nIn":1.,
            "surfaces":[{"surfaceId":"A","gapMm":2.,"nOut":1.5,"aperture":{"outerRadiusMm":3.},
                "shape":{"kind":"graph","version":1,"base":{"kind":"multiZone","zones":[z("i",0.,0.04),z("o",1.,0.044)]}}},
             {"surfaceId":"B","nOut":1.,"gapMm":50.,"aperture":{"outerRadiusMm":3.},
                "shape":{"kind":"graph","version":1,"base":{"kind":"plane"}}}],
            "innerMm":0.,"outerMm":2.,"powerMode":"surface","surfaceIndex":1})
    }
    fn close(v: &Value, reference: f64, tolerance: f64) {
        assert!(
            (v.as_f64().unwrap() - reference).abs() < tolerance,
            "{v} vs {reference}"
        );
    }
    #[test]
    fn point_targets_reject_cancelling_errors_and_honour_each_inequality() {
        let mut q = lens();
        q["gradient"] =
            json!({"mode":"adRequired","variables":["A.base.zone.i.c","A.base.zone.o.c"]});
        for (relation, expected) in [("=", 20.), (">=", 20.), ("<=", 22.)] {
            q["pointTarget"] =
                json!({"targetDptr":21.5, "relation":relation, "includeSamples":true});
            let answer = api(&q).unwrap();
            assert_eq!(answer["samples"], 130);
            assert_eq!(answer["rows"][0]["id"], "zoneDptr");
            close(&answer["rows"][0]["value"], expected, 1e-10);
            close(&answer["minDptr"], 20., 1e-10);
            close(&answer["maxDptr"], 22., 1e-10);
            for i in 0..130 {
                let row = &answer["rows"][i + 1];
                let outer = answer["radiiMm"][i].as_f64().unwrap() > 1.;
                assert_eq!(outer, i >= 65);
                close(&row["value"], if outer { 22. } else { 20. }, 1e-10);
                close(&row["derivatives"][usize::from(outer)], 500., 1e-10);
                close(&row["derivatives"][usize::from(!outer)], 0., 1e-10);
            }
        }
        q["outerMm"] = json!(1.);
        q["pointTarget"] = json!({"targetDptr":20.,"relation":"="});
        let answer = api(&q).unwrap();
        close(&answer["rows"][0]["value"], 20., 1e-10);
        assert_eq!(answer["samples"], 65);
        assert_eq!(answer["rows"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn zone_target_traces_match_the_profile_and_follow_moving_boundaries() {
        let mut q = lens();
        q.as_object_mut().unwrap().remove("innerMm");
        q.as_object_mut().unwrap().remove("outerMm");
        q["zoneId"] = json!("o");
        q["surfaces"][0]["shape"]["base"]["zones"][1]["k"] = json!(-1.);
        for mode in ["surface", "lens", "system"] {
            q["powerMode"] = json!(mode);
            let mut plot = q.clone();
            plot["profileSamples"] = json!(65);
            let curve = api(&plot).unwrap();
            let mut test = q.clone();
            test["pointTarget"] = json!({"targetDptr":22.,"relation":"=","includeSamples":true});
            test["gradient"] = json!({"mode":"adRequired","variables":["A.base.zone.o.innerMm","A.base.zone.o.k"]});
            let a = api(&test).unwrap();
            for j in 0..65 {
                close(
                    &a["rows"][j + 1]["value"],
                    curve["points"][j]["powerDptr"].as_f64().unwrap(),
                    1e-10,
                );
            }
            let mut fd = test.clone();
            fd.as_object_mut().unwrap().remove("gradient");
            let perturb = |step: f64| {
                fd["surfaces"][0]["shape"]["base"]["zones"][1]["innerMm"] = json!(1. + step);
                api(&fd).unwrap()["rows"][33]["value"].as_f64().unwrap()
            };
            let mut f = perturb;
            close(
                &a["rows"][33]["derivatives"][0],
                (f(1e-5) - f(-1e-5)) / 2e-5,
                2e-7,
            );
        }
        q["surfaces"][1]["aperture"]["outerRadiusMm"] = json!(2.);
        q["pointTarget"] = json!({"targetDptr":22.,"relation":"="});
        assert_eq!(api(&q).unwrap_err().code, "BLOCKED_RAY");
    }

    #[test]
    fn point_target_is_a_separate_measure() {
        let mut q = lens();
        for invalid in [
            json!({}),
            json!({"relation":"!=","targetDptr":22.}),
            json!({"relation":"=","targetDptr":null}),
            json!({"relation":"=","targetDptr":22.,"ignored":true}),
        ] {
            q["pointTarget"] = invalid;
            assert!(api(&q).is_err());
        }
        q["pointTarget"] = json!({"targetDptr":22.,"relation":"="});
        for k in ["rings", "profileSamples", "fit"] {
            let mut bad = q.clone();
            bad[k] = json!(12);
            assert!(api(&bad).is_err());
        }
    }
    #[test]
    fn two_annuli_power_weighted_by_area_and_exact_surface_gradients() {
        let mut q = lens();
        q["gradient"] =
            json!({"mode":"adRequired","variables":["A.base.zone.i.c","A.base.zone.o.c"]});
        let a = api(&q).unwrap();
        close(&a["rows"][0]["value"], 21.5, 1e-11);
        close(&a["rows"][1]["value"], 0.75_f64.sqrt(), 1e-11);
        close(&a["rows"][0]["derivatives"][0], 125., 1e-9);
        close(&a["rows"][0]["derivatives"][1], 375., 1e-9);
        q["powerReference"] = json!("paraxial");
        let d = api(&q).unwrap();
        close(&d["rows"][0]["value"], 1.5, 1e-11);
        close(&d["rows"][0]["derivatives"][0], -375., 1e-9);
    }
    #[test]
    fn moving_join_changes_the_area_and_ray_heights() {
        let mut q = lens();
        q["gradient"] = json!({"mode":"adRequired","variables":["A.base.zone.o.innerMm"]});
        let a = api(&q).unwrap();
        close(&a["rows"][0]["derivatives"][0], -1., 1e-10);
        close(
            &a["rows"][1]["derivatives"][0],
            0.5 / 0.75_f64.sqrt(),
            1e-10,
        );
        q["powerMode"] = json!("system");
        for interval in ["both", "i", "o"] {
            if interval != "both" {
                q.as_object_mut().unwrap().remove("innerMm");
                q.as_object_mut().unwrap().remove("outerMm");
                q["zoneId"] = json!(interval);
            }
            q["gradient"]["mode"] = json!("adRequired");
            let a = api(&q).unwrap();
            q["gradient"]["mode"] = json!("finiteDifferenceCheck");
            q["gradient"]["step"] = json!(1e-5);
            let b = api(&q).unwrap();
            for i in 0..=1 {
                close(
                    &b["rows"][i]["derivatives"][0],
                    a["rows"][i]["derivatives"][0].as_f64().unwrap(),
                    2e-7,
                );
            }
        }
        q["powerMode"] = json!("surface");
        q["gradient"] =
            json!({"mode":"adRequired","variables":["A.base.zone.o.innerMm","A.outerRadius"]});
        let ring = api(&q).unwrap();
        close(&ring["rows"][0]["value"], 22., 1e-10);
        close(&ring["rows"][0]["derivatives"][0], 0., 1e-10);
        q.as_object_mut().unwrap().remove("zoneId");
        let disk = api(&q).unwrap();
        close(&disk["rows"][0]["value"], 22. - 2. / 9., 1e-10);
        close(&disk["rows"][0]["derivatives"][0], -4. / 9., 1e-10);
        close(&disk["rows"][0]["derivatives"][1], 4. / 27., 1e-10);
        q["zoneId"] = json!("missing");
        assert!(api(&q).is_err());
        q["zoneId"] = json!("o");
        q["innerMm"] = json!(1.);
        assert!(api(&q).is_err());
        q.as_object_mut().unwrap().remove("zoneId");
        assert!(api(&q).is_err());
    }
    #[test]
    fn plane_and_principal_plane_conventions_are_distinct() {
        let mut q = lens();
        q.as_object_mut().unwrap().remove("innerMm");
        q.as_object_mut().unwrap().remove("outerMm");
        q["powerMode"] = json!("equivalent");
        q["gradient"] = json!({"mode":"adRequired","variables":["A.base.zone.i.c","A.gap"]});
        let e = api(&q).unwrap();
        close(&e["rows"][0]["value"], 20., 1e-12);
        close(&e["rows"][0]["derivatives"][0], 500., 1e-10);
        close(&e["rows"][0]["derivatives"][1], 0., 1e-12);
        q["surfaces"][1]["shape"]["base"] = json!({"kind":"conic","c":-0.02,"k":0.});
        let e = api(&q).unwrap();
        close(
            &e["rows"][0]["value"],
            20. + 10. - 2. * 20. * 10. / 1500.,
            1e-11,
        );
        close(&e["rows"][0]["derivatives"][1], -20. * 10. / 1500., 1e-11);
        q["surfaces"][1]["shape"]["base"] = json!({"kind":"plane"});
        q.as_object_mut().unwrap().remove("surfaceIndex");
        q["gradient"] = json!({"mode":"adRequired","variables":["B.gap","A.gap"]});
        q["powerMode"] = json!("image");
        let plane = api(&q).unwrap();
        close(&plane["rows"][0]["value"], 20., 1e-12);
        close(&plane["rows"][0]["derivatives"][0], -0.4, 1e-12);
        close(&plane["rows"][0]["derivatives"][1], 0., 1e-12);
        q["powerMode"] = json!("defocus");
        let df = api(&q).unwrap();
        close(
            &df["rows"][0]["value"],
            20. - 20. / (1. - 0.04 / 1.5),
            1e-11,
        );
        let focus = 50. - 2. / 1.5;
        q["surfaces"][1]["gapMm"] = json!(focus);
        close(&api(&q).unwrap()["rows"][0]["value"], 0., 1e-12);
        q["surfaces"][1]["gapMm"] = json!(0.);
        assert!(api(&q).is_err());
        q["surfaces"][1]["gapMm"] = json!(50.);
        q["powerMode"] = json!("image");
        q["surfaces"][1]["nOut"] = json!(1.33);
        q["detectorPose"] = json!({"originMm":[0.,0.,2.]});
        close(&api(&q).unwrap()["rows"][0]["value"], 1330. / 52., 1e-12);
        q["detectorPose"]["anglesRad"] = json!([0.01, 0., 0.]);
        assert!(api(&q).is_err());
    }
    #[test]
    fn isolate_the_selected_element_and_keep_original_labels() {
        let mut q = lens();
        q["powerMode"] = json!("lens");
        let original = api(&q).unwrap();
        let extra = json!({"surfaceId":"P","gapMm":4.,"nOut":1.,
            "shape":{"kind":"graph","version":1,"base":{"kind":"conic","c":0.03,"k":0.}}});
        q["nIn"] = json!(1.6);
        q["surfaces"].as_array_mut().unwrap().insert(0, extra);
        assert!(api(&q).is_err());
        q["surfaceIndex"] = json!(2);
        let isolated = api(&q).unwrap();
        assert_eq!(isolated["surfaceIndex"], 2);
        assert_eq!(isolated["referenceSurfaceId"], "B");
        assert_eq!(isolated["rows"], original["rows"]);
        q["surfaceIndex"] = json!(3);
        assert!(api(&q).is_err());
        q["surfaceIndex"] = json!(2);
        q["surfaces"][1]["gapMm"] = json!(0.);
        assert!(api(&q).is_err());
    }
    #[test]
    fn thick_plano_convex_compared_to_snell_and_paraxial_transfer() {
        let mut q = lens();
        q["powerMode"] = json!("system");
        q["outerMm"] = json!(0.8);
        q["profileSamples"] = json!(5);
        let a = api(&q).unwrap();
        close(&a["paraxialDptr"], 20. / (1. - 2. * 0.02 / 1.5), 1e-11);
        for r in a["points"].as_array().unwrap().iter().skip(1) {
            let h = r["radiusMm"].as_f64().unwrap();
            let sag = 25. - (625. - h * h).sqrt();
            let alpha = (h / (25. * 1.5)).asin() - (h / 25.).asin();
            let height = h + (2. - sag) * alpha.tan();
            let beta = (1.5 * alpha.sin()).asin();
            let expected = -1000. * beta.tan() / height;
            close(&r["powerDptr"], expected, 1e-9);
            q["surfaceIndex"] = json!(2);
            q["outerMm"] = json!(height);
            let b = api(&q).unwrap();
            close(&b["points"][4]["powerDptr"], expected, 1e-8);
        }
    }
    #[test]
    fn both_modes_set_zone_mean_and_agree_with_central_differences() {
        let mut q = lens();
        q["innerMm"] = json!(1.);
        for mode in ["surface", "system"] {
            q["powerMode"] = json!(mode);
            q["gradient"] = json!({"mode":"adRequired","variables":["A.base.zone.o.c","A.base.zone.i.c","A.gap"]});
            let a = api(&q).unwrap();
            q["gradient"]["mode"] = json!("finiteDifferenceCheck");
            q["gradient"]["step"] = json!(1e-6);
            let d = api(&q).unwrap();
            for col in 0..3 {
                close(
                    &d["rows"][0]["derivatives"][col],
                    a["rows"][0]["derivatives"][col].as_f64().unwrap(),
                    1e-5,
                );
            }
            q.as_object_mut().unwrap().remove("gradient");
            q["fit"] = json!({"targetDptr":23.});
            let value = api(&q).unwrap();
            q.as_object_mut().unwrap().remove("fit");
            let mut verify = q.clone();
            verify["surfaces"][0]["shape"]["base"]["zones"][1]["c"] = value["curvature"].clone();
            verify["rings"] = json!(32);
            close(&api(&verify).unwrap()["rows"][0]["value"], 23., 1e-8);
        }
    }
    #[test]
    fn blocked_samples_do_not_become_zero_power() {
        let mut q = lens();
        q["powerMode"] = json!("system");
        q["surfaces"][1]["aperture"]["outerRadiusMm"] = json!(0.9);
        assert_eq!(api(&q).unwrap_err().code, "BLOCKED_RAY");
        q["profileSamples"] = json!(5);
        let profile = api(&q).unwrap();
        assert!(profile["points"][1]["powerDptr"].is_number());
        let edge = profile["points"].as_array().unwrap().last().unwrap();
        assert!(edge["powerDptr"].is_null());
        assert_eq!(edge["issue"]["code"], "BLOCKED_RAY");
        q["surfaces"][1]["pose"] = json!({"anglesRad":[0.1,0.,0.]});
        assert_eq!(api(&q).unwrap_err().code, "UNSUPPORTED_POWER_GEOMETRY");
    }
}
