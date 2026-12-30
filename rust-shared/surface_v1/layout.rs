//! Finite, unweighted layout rays. These are deliberately separate from
//! quadrature points: changing the drawing density cannot change an RMS.
use super::{
    aim::{Layout, Solver},
    design::{Book, Tape},
    forward::{values, Dual as D},
    geometry::Chart,
    intersect::Ray,
    issue,
    train::{Field, Path, System},
    Result,
};
use serde_json::{json, Value};
use std::f64::consts::TAU;
mod emitter;

// Tabulate actual sag for the viewer. Section cuts and mesh vertices share
// the same local polar table. This approximation is never used by follow().
fn mesh(req: &Value, sys: &System, x: &[D<0>], indices: &[usize]) -> Result<Vec<Value>> {
    const R: usize = 40;
    const M: usize = 80;
    let mut out = vec![];
    for &i in indices {
        let face = sys
            .faces
            .get(i)
            .ok_or_else(|| issue("INVALID_INPUT", "Unknown layout face"))?;
        let ap = face.aperture.as_ref().ok_or_else(|| {
            issue(
                "INVALID_INPUT",
                "Set a finite radius for the surface display",
            )
            .at("surfaceId", face.shape.id.as_str())
        })?;
        let radius = x[ap.outer].x;
        let chart = Chart::new(&face.shape, x)?;
        let bounds = super::physical::profile::zones(&req["surfaces"][i]);
        let count = if bounds.is_empty() { R } else { 2 * R };
        let mut radii: Vec<_> = (0..=count)
            .map(|k| radius * k as f64 / count as f64)
            .collect();
        radii.extend(bounds.into_iter().filter(|r| *r < radius));
        radii.sort_by(f64::total_cmp);
        radii.dedup_by(|a, b| (*a - *b).abs() < 1e-13);
        let mut sag = Vec::with_capacity(radii.len() * M);
        for j in 0..M {
            let (s, c) = (TAU * j as f64 / M as f64).sin_cos();
            for &r in &radii {
                let z = chart
                    .point([r * c, r * s], x)
                    .map_err(|e| e.at("surfaceId", face.shape.id.as_str()))?
                    .0
                    .v
                    .x;
                sag.push(z);
            }
        }
        let mut grid =
            json!({"face":i,"radius":radius,"radial":radii.len()-1,"angles":M,"sag":sag});
        if count != R {
            grid["radii"] = json!(radii);
        }
        if let Some(d) = face.physical.as_ref().and_then(|p| p.diffraction.as_ref()) {
            grid["relief"] = super::physical::profile::relief_table(d, radius)?;
        }
        out.push(grid);
    }
    Ok(out)
}

// Drawing-only alternative when no stop-centred chief can be aimed. Solve
// the SAME image coordinates through a point just inside the first clear rim.
// A failed solve is never counted as a clip or replaced in the requested rays.
fn rim_reference(
    sys: &System,
    x: &[D<0>],
    layout: &Layout<0>,
    aim: &mut Solver,
) -> Option<(Ray<0>, Path<0>)> {
    let Field::Image(keys, _) = sys.field else {
        return None;
    };
    let stop = sys.stop.as_ref()?;
    if stop.at == 0 {
        return None;
    }
    let first = sys.faces.first()?.aperture.as_ref()?;
    let [a, b] = keys.map(|k| x[k].x);
    let radius = a.hypot(b);
    if radius <= 1e-12 {
        return None;
    }
    let rim = x[first.outer].x * (1.0 - 1e-7);
    let mut best = None;
    let mut distance = f64::INFINITY;
    for side in [-1., 1.] {
        let target = [a, b].map(|v| side * rim * (v / radius));
        let target = std::array::from_fn(|i| target[i] + first.center[i]);
        let Ok(ray) = aim.layout_rim(layout, target) else {
            continue;
        };
        // Validate the physical ray through every aperture, including the
        // original stop. No continuation outside the surface is drawable.
        let Ok(path) = sys.follow(
            x,
            &mut Tape::values(),
            &layout.f,
            layout.det,
            ray,
            false,
            true,
            None,
            None,
        ) else {
            continue;
        };
        let Some([u, v]) = path.xy else { continue };
        if path.singular.is_some() || (u.x - a).hypot(v.x - b) > 1e-8 {
            continue;
        }
        let front = layout.f[0].local(path.tracked.first()?.p);
        if (front[0].x - target[0]).hypot(front[1].x - target[1]) > 1e-8 {
            continue;
        }
        let p = layout.f[stop.at].local(path.tracked.get(stop.at)?.p);
        let delta = (p[0].x - x[stop.center[0]].x).hypot(p[1].x - x[stop.center[1]].x);
        if delta < distance {
            distance = delta;
            best = Some((ray, path));
        }
    }
    best
}

fn record(
    field: usize,
    point: usize,
    layout: &Layout<0>,
    ray: Ray<0>,
    path: &Path<0>,
    [a, b]: [D<0>; 2],
) -> Value {
    let mut pts = Vec::with_capacity(path.tracked.len() + 2);
    pts.push(values(ray.o));
    pts.extend(path.tracked.iter().map(|p| values(p.p)));
    pts.push(values(layout.det.world([a, b, D::default()])));
    json!({"field":field,"point":point,"points":pts,"incident":values(ray.d)})
}

#[derive(Default)]
struct Drawing {
    rays: Vec<Value>,
    diagnostics: Vec<Value>,
    blocked: Vec<Value>,
    references: Vec<Value>,
}

fn trace_field(
    sys: &System,
    b: &Book,
    points: &[[f64; 2]],
    field: usize,
    allow_rim: bool,
    drawing: &mut Drawing,
) -> Result<()> {
    let x = b.values::<0>();
    let work = b.values::<4>();
    let l = Layout::new(sys, &x);
    let mut tape = Tape::default();
    let mut aim = Solver::new(sys, &work);
    let mut missed_chief = None;
    let dir = match aim.field(&l, &mut tape) {
        Ok(dir) => dir,
        Err(e) if allow_rim && e.code == "AIM_FAILED" => {
            let center = points.iter().position(|uv| *uv == [0., 0.]);
            let Some(point) = center else { return Err(e) };
            let Some((ray, path)) = rim_reference(sys, &x, &l, &mut aim) else {
                return Err(e);
            };
            let Some(hit) = path.xy else { return Err(e) };
            missed_chief = Some(point);
            drawing
                .diagnostics
                .push(json!({"field":field,"point":point,"issue":e}));
            drawing
                .references
                .push(record(field, point, &l, ray, &path, hit));
            ray.d
        }
        Err(e) => return Err(e),
    };
    for (i, uv) in points.iter().enumerate() {
        if missed_chief == Some(i) {
            continue;
        }
        tape.records.clear();
        let before = aim.report.stop_recoveries;
        let shadows = aim.report.front_shadows;
        let hit = aim
            .launch(
                &l,
                dir,
                uv.map(|q| D::constant(q) * x[sys.radius]),
                &mut tape,
            )
            .and_then(|ray| {
                sys.follow(&x, &mut tape, &l.f, l.det, ray, false, true, None, None)
                    .map(|p| (ray, p))
            });
        match hit {
            Ok((ray, path)) => {
                if let Some(hit) = path.xy {
                    drawing.rays.push(record(field, i, &l, ray, &path, hit));
                } else {
                    // These are physical clips, separate from failed solves.
                    // No post-clip continuation is ever added to the drawing.
                    drawing
                        .blocked
                        .push(json!({"field":field,"point":i,"blockedAt":path.blocked,
                        "launchMm":values(ray.o),"incident":values(ray.d),
                        "stopResidualMm":sys.stop.as_ref().filter(|_| shadows == aim.report.front_shadows).map(|_|aim.report.last_residual),
                        "frontShadow":aim.report.front_shadows>shadows,
                        "recoveredAim":aim.report.stop_recoveries>before}));
                }
            }
            Err(e) => drawing
                .diagnostics
                .push(json!({"field":field,"point":i,"issue":e})),
        }
    }
    Ok(())
}
pub fn api(req: &Value) -> Result<Value> {
    let fields = req["layoutFields"]
        .as_array()
        .ok_or_else(|| issue("INVALID_INPUT", "Missing layout fields"))?;
    let uv: Vec<[f64; 2]> = serde_json::from_value(req["layoutPoints"].clone())
        .map_err(|_| issue("INVALID_INPUT", "Invalid layout points"))?;
    let faces: Vec<usize> = serde_json::from_value(req["layoutFaces"].clone())
        .map_err(|_| issue("INVALID_INPUT", "Invalid layout faces"))?;
    let surfaces = req["surfaces"].as_array().map_or(0, Vec::len);
    if fields.is_empty()
        || fields.len() > 256
        || faces.len() > 64
        || uv.len() > 32768
        || fields.len() * uv.len() * (surfaces + 2) > 1_000_000
        || uv.iter().any(|p| p[0].hypot(p[1]) > 1. + 1e-12)
    {
        return Err(issue(
            "INVALID_INPUT",
            "Layout limits or normalized pupil exceeded",
        ));
    }
    let mut v = req.clone();
    let mut drawing = Drawing::default();
    let allow_rim = req["layoutRimReference"] == true;
    let mut shapes = vec![];
    let mut source = None;
    for (i, field) in fields.iter().enumerate() {
        let mut book = Book::default();
        v["field"] = field.clone();
        let sys = System::read(&mut book, &v)?;
        if i == 0 {
            shapes = mesh(req, &sys, &book.values(), &faces)?;
        }
        if let Some(layout) = req.get("layoutSource").filter(|q| !q.is_null()) {
            if fields.len() != 1 {
                return Err(issue(
                    "INVALID_INPUT",
                    "Exactly one layout field for an emitter",
                ));
            }
            source = Some(emitter::draw(layout, &sys, &book, &uv, &mut drawing)?);
        } else if !uv.is_empty() {
            if let Err(e) = trace_field(&sys, &book, &uv, i, allow_rim, &mut drawing) {
                drawing.diagnostics.push(json!({"field":i,"issue":e}));
            }
        }
    }
    let Drawing {
        rays,
        diagnostics,
        blocked,
        references,
    } = drawing;
    let mut result = json!({"rays":rays,"meshes":shapes,"blocked":blocked.len(),"blockedRays":blocked,"attempted":fields.len()*uv.len(),"diagnostics":diagnostics});
    if let Some(info) = source {
        result["attempted"] = info["attempted"].clone();
        result["source"] = info;
    }
    if !references.is_empty() {
        result["rimReferences"] = Value::Array(references);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::super::{
        shape::tests::{call, close},
        train::tests::e1,
    };
    use super::*;
    #[test]
    fn front_rim_is_a_separate_opt_in_reference_not_a_chief() {
        let mut v = e1();
        v["op"] = json!("traceLayout");
        v["layoutFaces"] = json!([]);
        v["layoutPoints"] = json!([[0, 0], [0, 0.5]]);
        v["layoutFields"] = json!([{"kind":"imageHeight","xyMm":[0,1.2]}]);
        v["detectorZMm"] = json!(10.);
        v["pupilRule"]["domain"] = json!("stop");
        v["pupilRadiusMm"] = json!(0.5);
        v["stopSurfaceId"] = json!("S2");
        v["surfaces"] = json!([
            {"surfaceId":"S1","interaction":"pass","gapMm":10,"aperture":{"outerRadiusMm":1},
             "shape":{"version":1,"kind":"graph","base":{"kind":"plane"},
                "deformations":[{"id":"h","kind":"nurbsHeight","degreeU":1,"degreeV":1,
                  "U":[0,0,1,1],"V":[0,0,1,1],"xmin":-1,"xmax":1,"ymin":-1,"ymax":1,
                  "points":[[[0,1],[0,1]],[[0,1],[0,1]]]}]}},
            {"surfaceId":"S2","interaction":"pass","aperture":{"outerRadiusMm":0.5},
             "shape":{"version":1,"kind":"graph","base":{"kind":"plane"}}}
        ]);
        // A ray through (S2,0) and (image,1.2) needs y=-1.2 at S1.
        let original = call(&v);
        assert!(original.get("rimReferences").is_none());
        assert_eq!(original["diagnostics"][0]["issue"]["code"], "AIM_FAILED");
        v["layoutRimReference"] = json!(true);
        let shown = call(&v);
        assert_eq!(shown["diagnostics"][0]["issue"]["code"], "AIM_FAILED");
        assert_eq!(shown["diagnostics"][0]["point"], 0);
        assert_eq!(shown["rays"].as_array().unwrap().len(), 1);
        assert_eq!(shown["rays"][0]["point"], 1);
        close(&shown["rays"][0]["points"][2][1], 0.25, 1e-9);
        let r = &shown["rimReferences"][0]["points"];
        close(&r[1][1], -0.9999999, 1e-9);
        close(&r[2][1], 0.10000005, 1e-9);
        close(&r[3][1], 1.2, 1e-9);
        // Even the rim would need y=0.1 mm at S2. A smaller opening
        // must prevent drawing this reference.
        v["surfaces"][1]["aperture"]["outerRadiusMm"] = json!(0.05);
        let blocked = call(&v);
        assert!(blocked.get("rimReferences").is_none());
        assert!(blocked["rays"].as_array().unwrap().is_empty());
    }
    #[test]
    fn polar_mesh_accepts_the_normalization_circle_but_not_a_larger_aperture() {
        let mut v = e1();
        v["op"] = json!("traceLayout");
        v["layoutFaces"] = json!([0]);
        v["layoutPoints"] = json!([]);
        v["layoutFields"] = json!([{"kind":"parallel","direction":[0,0,1]}]);
        v["surfaces"][0]["aperture"] = json!({"outerRadiusMm":9.});
        v["surfaces"][0]["shape"]["base"] = json!({"kind":"conic","c":0,"k":0});
        for (kind, term, rim) in [
            ("qcon", json!({"n":0,"a":0.01}), 0.01),
            ("qbfs", json!({"n":0,"a":0.01}), 0.),
            ("q2d", json!({"n":0,"m":0,"component":"cos","a":0.01}), 0.),
            ("zernikeRMS", json!({"n":0,"m":0,"a":0.01}), 0.01),
        ] {
            v["surfaces"][0]["shape"]["deformations"] =
                json!([{"kind":kind,"id":"a","L":9.,"terms":[term]}]);
            let result = call(&v);
            let mesh = &result["meshes"][0];
            let steps = mesh["radial"].as_u64().unwrap() as usize;
            let angles = mesh["angles"].as_u64().unwrap() as usize;
            assert_eq!(mesh["radius"], 9.);
            for j in 0..angles {
                close(&mesh["sag"][j * (steps + 1) + steps], rim, 1e-14);
            }
            v["surfaces"][0]["shape"]["deformations"][0]["L"] = json!(9. - 1e-9);
            assert_eq!(api(&v).unwrap_err().code, "OUTSIDE_DOMAIN");
        }
    }
    #[test]
    fn projection_layout_matches_analysis_and_skips_dark_cells() {
        let mut v = e1();
        v["op"] = json!("traceLayout");
        v["layoutFaces"] = json!([]);
        v["layoutPoints"] = json!([[0, 0], [0.125, 0]]);
        v["layoutFields"] = json!([{"kind":"parallel","direction":[0,0,1]}]);
        v["layoutSource"] = json!({
            "axis":"XZ","emitter":{"mode":"projection","distanceMm":55.,"widthMm":3.,"heightMm":2.,"columns":5,"rows":3,"samples":32},
            "sensor":{"widthMm":10.,"heightMm":5.,"shiftXMm":0.3,"tiltYDeg":4.,"defocusMm":2.}});
        let result = call(&v);
        let selected = &result["source"]["selected"];
        assert_eq!(result["attempted"], 10);
        assert_eq!(selected[0]["pointNumber"], 6);
        assert_eq!(selected[2]["pointNumber"], 8);
        let center = &result["rays"][4];
        assert_eq!(center["points"][0], json!([0., 0., -55.]));
        assert_eq!(center["inside"], true);
        let mut physical = v.clone();
        physical["op"] = json!("physicalTrace");
        physical["emitter"] = v["layoutSource"]["emitter"].clone();
        physical["sensor"] = v["layoutSource"]["sensor"].clone();
        physical["probe"] = json!([0.125, 0]);
        let trace = call(&physical);
        assert_eq!(
            trace["probes"][0]["sensorMm"],
            result["rays"][5]["sensorMm"]
        );
        v["layoutSource"]["emitter"]["pattern"] = json!("bars");
        let result = call(&v);
        assert_eq!(result["attempted"], 6);
        assert_eq!(result["source"]["selected"][1]["pointNumber"], 8);
        v["layoutSource"]["axis"] = json!("BOTH");
        assert_eq!(call(&v)["attempted"], 18);
    }
    #[test]
    fn illumination_fan_uses_real_width_and_finite_origin() {
        let mut v = e1();
        v["op"] = json!("traceLayout");
        v["layoutFaces"] = json!([]);
        v["layoutPoints"] = json!([[0, 0], [0.5, 0]]);
        v["layoutFields"] = json!([{"kind":"parallel","direction":[0,0,1]}]);
        v["layoutSource"] = json!({"axis":"XZ","emitter":{"mode":"illumination","profile":"disk",
            "angular":"cone","halfAngleDeg":0.7,"widthMm":0.2,"heightMm":0.3,"distanceMm":8.},"sensor":{}});
        let result = call(&v);
        assert_eq!(result["attempted"], 6);
        assert_eq!(result["rays"][2]["points"][0], json!([-0.1, 0., -8.]));
        v["layoutSource"]["emitter"]["angular"] = json!("parallel");
        for (profile, expected) in [("disk", 0.05), ("rectangle", 0.05), ("gaussian", 0.125)] {
            v["layoutSource"]["emitter"]["profile"] = json!(profile);
            let result = call(&v);
            assert_eq!(result["attempted"], 2);
            close(&result["rays"][1]["points"][0][0], expected, 1e-12);
        }
    }
    #[test]
    fn layout_uses_real_intersection_and_detector() {
        let mut v = e1();
        v["op"] = json!("traceLayout");
        v["layoutPoints"] = json!([[0, 0], [0.5, 0], [0, 0.75]]);
        v["layoutFields"] =
            json!([{"kind":"parallel","direction":[0,0,1]},{"kind":"imageHeight","xyMm":[0,1.25]}]);
        v["layoutFaces"] = json!([0]);
        v["surfaces"][0]["aperture"] = json!({"outerRadiusMm":4.});
        let r = call(&v);
        assert_eq!(r["rays"].as_array().unwrap().len(), 6);
        assert_eq!(r["rays"][0]["points"].as_array().unwrap().len(), 3);
        close(&r["rays"][3]["points"][2][1], 1.25, 1e-8);
        let sag = r["rays"][1]["points"][1][2].as_f64().unwrap();
        close(&r["meshes"][0]["sag"][20], sag, 1e-11);
        let radius = r["meshes"][0]["radius"].as_f64().unwrap();
        let c = v["surfaces"][0]["shape"]["base"]["c"].as_f64().unwrap();
        let u = radius * 0.5;
        close(
            &r["meshes"][0]["sag"][20],
            0.5 * c * u * u + 1e-5 * u.powi(4),
            1e-12,
        );
    }
}
