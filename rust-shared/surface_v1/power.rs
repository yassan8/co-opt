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

struct ZonePower {
    sys: System,
    surface: usize,
    last: usize,
    whole: bool,
    delta: bool,
    low: f64,
    high: f64,
    joins: Vec<f64>,
    nodes: Vec<(f64, f64)>,
    profile: usize,
}
impl ZonePower {
    fn read(v: &Value, b: &mut Book) -> Result<Self> {
        let surfaces = v["surfaces"]
            .as_array()
            .filter(|s| (1..=256).contains(&s.len()))
            .ok_or_else(|| invalid("Expected a sequential prescription"))?;
        let surface = if let Some(id) = v.get("surfaceId") {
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
        let whole = match v["powerMode"].as_str() {
            Some("surface") => false,
            Some("system") => true,
            _ => return Err(invalid("powerMode must be surface or system")),
        };
        let delta = match v.get("powerReference") {
            None => false,
            Some(t) if t == "absolute" => false,
            Some(t) if t == "paraxial" => true,
            _ => return Err(invalid("powerReference must be absolute or paraxial")),
        };
        let limit = surfaces[surface]["aperture"]["outerRadiusMm"].as_f64();
        let low = number(v, "innerMm", 0.)?;
        let high = number(v, "outerMm", limit.unwrap_or(0.))?;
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
        let mut q = json!({"wavelengthNm":v["wavelengthNm"],"nIn":number(v,"nIn",1.)?,
            "originZMm":-(high*4.).max(50.),"surfaces":surfaces,
            "pupilRadiusMm":high,"stopSurfaceId":surfaces[surface]["surfaceId"],"stopCenterMm":[0.,0.],
            "pupilRule":{"version":1,"kind":"gaussDisk","rings":1,"domain":"stop","illumination":"uniform","normalization":"mean"}
        });
        if let Some(z) = v.get("launchZMm") {
            q["originZMm"] = json!(finite(z, "launchZMm")?);
        }
        let sys = System::read(b, &q)?;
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
        let joins = if let Base::MultiZone(p) = &sys.faces[surface].shape.base {
            p.0.iter()
                .skip(1)
                .map(|z| z.inner)
                .filter(|&r| r > low && r < high)
                .collect::<Vec<_>>()
        } else {
            vec![]
        };
        let mut nodes = Vec::new();
        let mut left = low * low;
        for r in joins.iter().copied().chain([high]) {
            let right = r * r;
            if right <= left {
                return Err(invalid("Zone width is below numeric resolution"));
            }
            for &(u, w) in pupil::nodes(n)? {
                nodes.push((
                    (left + (right - left) * u).sqrt(),
                    w * (right - left) / (high * high - low * low),
                ));
            }
            left = right;
        }
        Ok(Self {
            sys,
            surface,
            last,
            whole,
            delta,
            low,
            high,
            joins,
            nodes,
            profile,
        })
    }
    fn incident(&self) -> Key {
        self.sys.faces[..self.surface]
            .iter()
            .rev()
            .find_map(|f| f.nout)
            .unwrap_or(self.sys.index)
    }
    fn single<const N: usize>(&self, x: &[D<N>], r: f64) -> Result<D<N>> {
        let f = &self.sys.faces[self.surface];
        let z = f.shape.spatial(D::default(), D::constant(r), x)?;
        // Sagittal normal curvature z'/(r sqrt(1+z'^2)). Exactly 1/R
        // on a sphere. Use the Hessian limit at the vertex.
        let curvature = if r == 0. {
            z.yy
        } else {
            z.y / (z.y.sq() + 1.).sqrt() / r
        };
        let n = f
            .nout
            .ok_or_else(|| invalid("Surface power requires a refractive interface"))?;
        Ok(curvature * (x[n] - x[self.incident()]) * 1000.)
    }
    fn paraxial<const N: usize>(&self, x: &[D<N>], l: &Layout<N>) -> Result<D<N>> {
        if !self.whole {
            return self.single(x, 0.);
        }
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
        if h.x.abs() < 1e-12 {
            return Err(issue("SINGULAR_POWER", "Paraxial focus on the back vertex"));
        }
        Ok(-a * 1000. / h)
    }
    fn at<const N: usize>(
        &self,
        x: &[D<N>],
        l: &Layout<N>,
        solver: &mut Solver,
        tape: &mut Tape,
        r: f64,
    ) -> Result<D<N>> {
        if let Some(a) = &self.sys.faces[self.surface].aperture {
            if r < x[a.inner].x - 1e-10 || r > x[a.outer].x + 1e-10 {
                return Err(issue("BLOCKED_RAY", "Outside clear zone"));
            }
        }
        if !self.whole {
            return self.single(x, r);
        }
        let zero = D::default();
        let direction = [zero, zero, D::constant(1.)];
        let target = [zero, D::constant(r)];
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
        let mut out = Output::new(json!({
            "surfaceId":target.shape.id,"surfaceIndex":self.surface+1,
            "powerMode":if self.whole {"system"}else{"surface"},
            "powerReference":if self.delta{"paraxial"}else{"absolute"},
            "referenceSurfaceId":self.sys.faces[self.last].shape.id,
            "indexBefore":x[self.incident()].x,
            "indexAfter":x[target.nout.unwrap_or(self.incident())].x,
            "innerMm":self.low,"outerMm":self.high,"joinsMm":self.joins,
            "wavelengthNm":self.sys.wavelength,"paraxialDptr":axis.x,
            "unit":"D","measure":"area"
        }));
        let mut sample = |r: f64| -> Result<D<N>> {
            let p = if r == 0. {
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
        if self.profile > 0 {
            // A chart may show gaps. Never draw a line through an obscuration
            // or interpolate a slope jump at a zone edge.
            let width = self.high - self.low;
            let mut radii = (0..self.profile)
                .map(|i| self.low + width * i as f64 / (self.profile - 1) as f64)
                .collect::<Vec<_>>();
            for &j in &self.joins {
                let epsilon = 1e-8 * j.max(1.);
                radii.retain(|r| (r - j).abs() > epsilon);
                radii.push((j - epsilon).max(self.low));
                radii.push((j + epsilon).min(self.high));
            }
            radii.sort_by(f64::total_cmp);
            radii.dedup();
            let mut points = Vec::new();
            let mut valid = 0;
            for r in radii {
                match sample(r) {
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
                .is_some_and(|a| self.low < x[a.inner].x)
            {
                return Err(issue(
                    "BLOCKED_RAY",
                    "The zone overlaps a central obscuration",
                ));
            }
            let mut values = Vec::with_capacity(self.nodes.len());
            let mut mean = D::default();
            for &(r, weight) in &self.nodes {
                let v = sample(r).map_err(|e| e.at("radiusMm", r))?;
                mean = mean + v * weight;
                values.push((v, weight));
            }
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
            out.meta["samples"] = json!(self.nodes.len());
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
