//! Legacy spot operands keep their exact centre, ring/grid positions and
//! equal ray weights. The versioned tracer supplies the real intercepts.
//! This internal adapter does not change any saved quadrature settings.
use super::{
    aim::{Layout, Solver},
    design::{invalid, solve, Book, Output, Problem, Tape},
    forward::Dual as D,
    issue,
    train::{System, TraceTarget},
    weighted::{reduce, Hit, Reference},
    Result,
};
use serde_json::{json, Value};

#[cfg(feature = "native-rayon")]
pub(super) mod device;

pub(super) fn evaluate(v: &Value) -> Result<Value> {
    let (book, problem) = compile(v)?;
    problem.evaluate(&book, v)
}

fn compile(v: &Value) -> Result<(Book, Spot)> {
    let count = v["rayCount"]
        .as_u64()
        .filter(|&n| (1..=1_048_576).contains(&n))
        .ok_or_else(|| invalid("Invalid spot ray count"))? as usize;
    let mut book = Book::default();
    let mut sys = System::read(&mut book, v)?;
    if sys.rule.transmitted() || sys.rule.inner_ratio != 0. || !sys.illumination.is_empty() {
        return Err(issue(
            "UNSUPPORTED_SAMPLING",
            "Choose a clear reference disk for the legacy spot pattern",
        ));
    }
    let target = v
        .get("targetFace")
        .map(|q| {
            q.as_u64()
                .filter(|&i| i < sys.faces.len() as u64)
                .map(|i| i as usize)
                .ok_or_else(|| invalid("Invalid target surface"))
        })
        .transpose()?;
    let x = book.values::<0>();
    // A conventional spot requests no UVs or surface events. Compile
    // inactive, exactly zero terms out of this local trace only. The Book
    // and the stored prescription continue to describe the original shape.
    if v["gradient"]["mode"] != "finiteDifferenceCheck" {
        if let Some(stop) = &sys.stop {
            for face in sys.faces.iter_mut().take(stop.at) {
                let (Some(_), Some(ap)) = (&face.aim_reference, &face.aperture) else {
                    continue;
                };
                let prefix = format!("{}.", face.shape.id);
                let active = v["gradient"]["variables"].as_array().is_some_and(|ids| {
                    ids.iter()
                        .filter_map(|id| id.as_str()?.strip_prefix(&prefix))
                        .any(|id| {
                            !id.starts_with("base.")
                                && !id.starts_with("pose.")
                                && !matches!(id, "gap" | "nOut" | "transmission")
                        })
                });
                if !active && super::shadow::zero_departure(&face.shape, ap, &x) {
                    face.shape = face.aim_reference.take().unwrap().base;
                }
            }
        }
    }
    let radius = x[sys.radius].x;
    let offsets = match v["pattern"].as_str() {
        Some("annular") => {
            let rings = v["ringCount"]
                .as_u64()
                .filter(|&n| (1..=64).contains(&n))
                .ok_or_else(|| invalid("Invalid ring count"))? as usize;
            super::super::generate_annular_offsets_flat(count, radius, rings)
        }
        Some("grid") => super::super::generate_centered_grid_offsets_flat(count, radius),
        _ => return Err(invalid("Unknown spot pattern")),
    };
    // Cross terms require every selected column in the same AD replay.
    // Longer lists and directional derivatives keep the scalar RMS model.
    let normal_columns =
        if v["rayNormal"].as_bool() == Some(true) && v["gradient"]["direction"].is_null() {
            v["gradient"]["variables"].as_array().map_or(0, Vec::len)
        } else {
            0
        };
    let problem = Spot {
        normal_columns,
        sys,
        target,
        offsets,
        radius,
        #[cfg(feature = "native-rayon")]
        diagram: false,
        #[cfg(feature = "native-rayon")]
        seeds: vec![],
        #[cfg(feature = "native-rayon")]
        accepted: std::cell::Cell::new(0),
        #[cfg(feature = "native-rayon")]
        workers: None,
        #[cfg(feature = "native-rayon")]
        device: None,
        #[cfg(feature = "native-rayon")]
        differentiated: std::cell::Cell::new(0),
    };
    Ok((book, problem))
}

impl Spot {
    fn evaluate(&self, book: &Book, v: &Value) -> Result<Value> {
        if v["gradient"].is_null() {
            return Ok(self.run(&book.values::<0>(), &mut Tape::values())?.meta);
        }
        solve(book, self, v)
    }
}

struct Spot {
    sys: System,
    target: Option<usize>,
    offsets: Vec<f64>,
    radius: f64,
    normal_columns: usize,
    #[cfg(feature = "native-rayon")]
    diagram: bool,
    #[cfg(feature = "native-rayon")]
    seeds: Vec<f64>,
    #[cfg(feature = "native-rayon")]
    accepted: std::cell::Cell<usize>,
    #[cfg(feature = "native-rayon")]
    workers: Option<std::sync::Arc<device::Workers>>,
    #[cfg(feature = "native-rayon")]
    device: Option<device::Samples>,
    #[cfg(feature = "native-rayon")]
    differentiated: std::cell::Cell<usize>,
}

// Lower triangle of J^T J for the two *signed* spot coordinates per
// transmitted ray. Offsets are in micrometres relative to the moving chief.
// The chief itself counts in the RMS denominator, as in weighted::reduce.
fn spot_normal<const N: usize>(
    hits: &[Hit<N>],
    reference: [D<N>; 2],
    passed: usize,
    cols: usize,
) -> Option<Vec<f64>> {
    if cols == 0 || cols > N || passed < 2 {
        return None;
    }
    let mut out = vec![0.; cols * (cols + 1) / 2];
    for [x, y] in hits.iter().filter_map(|hit| hit.xy) {
        let dx = x - reference[0];
        let dy = y - reference[1];
        let mut k = 0;
        for i in 0..cols {
            for j in 0..=i {
                out[k] += dx.d[i] * dx.d[j] + dy.d[i] * dy.d[j];
                k += 1;
            }
        }
    }
    for v in &mut out {
        *v *= 1e6 / passed as f64;
    }
    out.iter().all(|v| v.is_finite()).then_some(out)
}

impl Problem for Spot {
    fn run<const N: usize>(&self, x: &[D<N>], tape: &mut Tape) -> Result<Output<N>> {
        let sys = &self.sys;
        let target = self.target;
        let offsets = &self.offsets;
        let radius = self.radius;
        let work = x.iter().map(|a| D::<4>::constant(a.x)).collect::<Vec<_>>();
        let layout = Layout::new(sys, x);
        let mut solver = Solver::new(sys, &work);
        let direction = solver.field(&layout, tape)?;
        // Fields differ greatly in aiming cost near the edge of a pupil.
        // Split their independent rays as well as the outer field batch.
        // All reductions and the first failure remain in original ray order.
        #[cfg(feature = "native-rayon")]
        let (seeds, device, offset) = (&self.seeds, &self.device, tape.gradient_offset);
        let mut hits = vec![
            Hit {
                id: 0,
                xy: None,
                input: D::constant(1.),
                transmission: D::constant(1.)
            };
            offsets.len() / 2
        ];
        let trace = |first: usize,
                     buf: &mut [Hit<N>],
                     solver: &mut Solver<'_>,
                     tape: &mut Tape|
         -> Result<_> {
            let mut singular = None;
            let mut blocked = 0;
            for (index, hit) in buf.iter_mut().enumerate() {
                let id = first + index;
                hit.id = id;
                if tape.replay && tape.clipped_spots.get(blocked) == Some(&id) {
                    blocked += 1;
                    continue;
                }
                let uv = &offsets[2 * id..][..2];
                // The rim follows the physical stop. Keep the original rounded
                // offsets at the nominal point, and differentiate their scale.
                let xy = [uv[0], uv[1]]
                    .map(|u| D::constant(u) + (x[sys.radius] - radius) * (u / radius));
                // The square grid can include points outside the stop. They cannot
                // transmit, so do not solve an extrapolated surface at those targets.
                let p = if sys.stop.is_some()
                    && uv[0].hypot(uv[1]) > radius * (1. + 8. * f64::EPSILON)
                {
                    None
                } else {
                    #[cfg(feature = "native-rayon")]
                    if let Some(p) = device
                        .as_ref()
                        .and_then(|v| v.read::<N>(id, uv, solver, offset))
                    {
                        hit.xy = p;
                        continue;
                    }
                    #[cfg(feature = "native-rayon")]
                    if !tape.replay && N == 0 && !seeds.is_empty() {
                        let seed = &seeds[3 * id..][..3];
                        if seed[2] == 1. && seed[0].is_finite() && seed[1].is_finite() {
                            solver.prediction = Some([seed[0], seed[1]]);
                        }
                    }
                    let record_start = tape.records.len();
                    let path = solver
                        .launch(&layout, direction, xy, tape)
                        .and_then(|ray| {
                            sys.follow(
                                x,
                                tape,
                                &layout.f,
                                layout.det,
                                ray,
                                false,
                                false,
                                Some(TraceTarget::Spot(target)),
                                None,
                            )
                        })
                        .map_err(|e| e.at("rayId", id))?;
                    // Do not discard boundary or failed rays. A finite-difference
                    // perturbation has a new tape and must re-check the aperture.
                    if id != 0
                        && N == 0
                        && !tape.value_only
                        && !tape.replay
                        && path.xy.is_none()
                        && path.blocked.is_some()
                        && path.singular.is_none()
                    {
                        tape.clipped_spots.push(id);
                        tape.records.truncate(record_start);
                    }
                    if singular.is_none() {
                        singular = path.singular;
                    }
                    if id == 0 && path.xy.is_none() {
                        let mut err =
                            issue("REFERENCE_UNAVAILABLE", "Chief ray blocked").at("rayId", id);
                        if let Some(surface) = path.blocked {
                            err = err.at("surfaceId", surface);
                        }
                        return Err(err);
                    }
                    path.xy
                };

                hit.xy = p;
            }
            if tape.replay && blocked != tape.clipped_spots.len() {
                return Err(issue(
                    "NONSMOOTH",
                    "Clipped ray order changed during replay",
                ));
            }
            Ok(singular)
        };
        let mut singular = None;
        #[cfg(feature = "native-rayon")]
        let split = self.workers.is_some() && hits.len() >= 256 && rayon::current_num_threads() > 1;
        #[cfg(not(feature = "native-rayon"))]
        let split = false;
        if !split {
            singular = trace(0, &mut hits, &mut solver, tape)?;
        }
        #[cfg(feature = "native-rayon")]
        if split {
            use rayon::prelude::*;
            const WIDTH: usize = 128;
            let workers = self.workers.as_ref().unwrap();
            let lanes = tape.spot_lanes(hits.len().div_ceil(WIDTH))?;
            let partials = hits
                .par_chunks_mut(WIDTH)
                .zip(lanes.par_iter_mut())
                .enumerate()
                .map(|(k, (slice, lane))| {
                    workers.observe();
                    let mut aim = solver.fork(sys, &work);
                    let result = trace(k * WIDTH, slice, &mut aim, lane)?;
                    Ok((
                        result,
                        aim.report,
                        aim.accepted_predictions,
                        aim.device_tangents,
                    ))
                })
                .collect::<Vec<Result<_>>>();
            for partial in partials {
                let (err, stats, gpu, tangents) = partial?;
                solver.device_tangents += tangents;
                if singular.is_none() {
                    singular = err
                }
                solver.report.merge(&stats);
                solver.accepted_predictions += gpu;
            }
        }
        #[cfg(feature = "native-rayon")]
        if !tape.replay {
            self.accepted.set(solver.accepted_predictions);
        } else {
            self.differentiated.set(solver.device_tangents);
        }
        let chief = hits[0].xy;
        let Some([cx, cy]) = chief else {
            return Err(issue("REFERENCE_UNAVAILABLE", "Chief ray outside stop").at("rayId", 0));
        };
        let mut max_radius: f64 = 0.;
        let mut intercepts = Vec::new();
        for hit in &hits {
            if let Some([a, b]) = hit.xy {
                max_radius = max_radius.max((a.x - cx.x).hypot(b.x - cy.x));
            }
            if sys.details {
                let id = hit.id;
                intercepts.push(json!({"id":id,"offsetMm":&offsets[2*id..][..2],"xyMm":hit.xy.map(|q|q.map(|a|a.x))}));
            }
        }
        let metrics = reduce(&hits, Reference::Chief, chief)?;
        let mut m = metrics.details();
        m["diameterUm"] = json!(2000. * max_radius);
        m["pointCount"] = json!(hits.len());
        m["aiming"] = solver.report.meta();
        // The bounded Desktop diagram uses the exact rays of the scalar
        // operand. No events, blocked coordinates or AD data cross the IPC.
        #[cfg(feature = "native-rayon")]
        if self.diagram {
            let mut xy = Vec::with_capacity(2 * metrics.passed);
            for [u, v] in hits.iter().filter_map(|hit| hit.xy) {
                xy.push(Value::from(u.x * 1000.));
                xy.push(Value::from(v.x * 1000.));
            }
            m["imagePointsUm"] = Value::Array(xy);
        }
        if sys.details {
            m["intercepts"] = json!(intercepts);
        }
        let mut out = Output::new(m);
        if singular.is_none() && metrics.rms.x > 0. {
            out.normal = spot_normal(
                &hits,
                metrics.reference,
                metrics.passed,
                self.normal_columns,
            );
        }
        out.active = format!("{:016x}", metrics.mask);
        out.add("spotRmsUm", metrics.rms, "µm");
        if let Some(err) = singular {
            out.flag(err);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surface_v1::{shape::tests::close, train::tests::e1};
    #[cfg(feature = "native-rayon")]
    #[test]
    fn split_and_serial_spots_agree_including_errors_tangents_and_last_partial_lane() {
        use super::device::spot_batch;
        let mut base = plate();
        base["rayCount"] = json!(515);
        base["field"] = json!({"kind":"imageHeight","xyMm":[0.0,0.5]});
        base["surfaces"][0]["shape"]["base"] = json!({"kind":"conic","c":0.025,"k":-0.4});
        base["surfaces"][0]["interaction"] = json!("refract");
        base["surfaces"][0]["nOut"] = json!(1.43);
        base["gradient"] = json!({"mode":"adRequired","variables":["pupil.radius","S1.base.c","S1.base.k","S1.nOut"]});
        base["rayNormal"] = json!(true);
        let mut grid = base.clone();
        grid["pattern"] = json!("grid");
        let mut bad = base.clone();
        bad["surfaces"][0]["aperture"]["innerRadiusMm"] = json!(0.2);
        let batch = [base, bad, grid];
        let expected = batch
            .iter()
            .map(crate::surface_v1::execute)
            .collect::<Vec<_>>();
        assert_eq!(expected[0]["ok"], true, "{}", expected[0]["error"]);
        assert_eq!(expected[1]["error"]["code"], "REFERENCE_UNAVAILABLE");
        assert_eq!(expected[1]["error"]["rayId"], 0);
        assert_eq!(expected[2]["ok"], true);
        assert_eq!(
            expected[0]["result"]["rayNormal"].as_array().unwrap().len(),
            10
        );
        for n in [1, 2, 4] {
            let pool = rayon::ThreadPoolBuilder::new()
                .num_threads(n)
                .build()
                .unwrap();
            let (rows, workers, device_count) = pool.install(|| spot_batch(&batch, None));
            assert_eq!(rows, expected);
            assert!((1..=n).contains(&workers));
            assert_eq!(device_count, 0);
        }
    }
    fn plate() -> Value {
        let mut v = e1();
        v["op"] = json!("spotRequirement");
        // The base in this fixture is a plane. Drop the inherited E1
        // gradient with respect to the curvature of the original conic.
        v.as_object_mut().unwrap().remove("gradient");
        v["surfaces"][0] = json!({"surfaceId":"S1","shape":{"version":1,"kind":"graph","base":{"kind":"plane"}},"interaction":"pass","aperture":{"outerRadiusMm":4.}});
        v["pupilRule"]["domain"] = json!("stop");
        v["stopSurfaceId"] = json!("S1");
        v["pattern"] = json!("annular");
        v["ringCount"] = json!(2);
        v["rayCount"] = json!(9);
        v["returnRays"] = json!(true);
        v
    }
    #[test]
    #[cfg(feature = "native-rayon")]
    fn batch_predictor_checks_the_real_stop_before_replaying_derivatives() {
        use super::device::spot_batch;
        let mut q = plate();
        q["surfaces"][0]["gapMm"] = json!(4.);
        q["surfaces"][0]["aperture"]["outerRadiusMm"] = json!(6.);
        q["surfaces"].as_array_mut().unwrap().push(json!({
            "surfaceId":"stop","interaction":"pass","aperture":{"outerRadiusMm":4.},
            "shape":{"version":1,"kind":"graph","base":{"kind":"plane"}}
        }));
        q["stopSurfaceId"] = json!("stop");
        q["gradient"] = json!({"mode":"adRequired","variables":["pupil.radius"]});
        q["returnRays"] = json!(false);
        q["rayCount"] = json!(512);
        let input = vec![q; 8];
        let (want, _, _) = spot_batch(&input, None);
        assert_eq!(want[0]["ok"], true, "{:?}", want[0]["error"]);
        let (got, _, used) = spot_batch(
            &input,
            Some(|_, v| {
                Ok(v.chunks_exact(9)
                    .enumerate()
                    .flat_map(|(i, p)| {
                        if i % 2 == 0 {
                            [p[0], p[1], 1.]
                        } else {
                            [p[0] + 0.02, p[1], 1.]
                        }
                    })
                    .collect())
            }),
        );
        assert_eq!(got, want);
        assert_eq!(used, 2048);
        let bad: [crate::optimizer_spot::AimBatch; 3] = [
            |_, _| Err("offline".into()),
            |_, _| Ok(vec![]),
            |_, p| Ok(vec![f64::NAN; p.len() / 3]),
        ];
        for callback in bad {
            let (got, _, used) = spot_batch(&input, Some(callback));
            assert_eq!(got, want);
            assert_eq!(used, 0);
        }
    }
    #[test]
    #[cfg(feature = "native-rayon")]
    fn device_tangents_span_multiple_replays_and_retry_a_bad_last_column() {
        use super::device::{spot_batch, spot_batch_with_trace};
        let mut q = plate();
        q["rayCount"] = json!(512);
        q["returnRays"] = json!(false);
        q["field"] = json!({"kind":"parallel","direction":[0.,0.,1.]});
        let mut surfaces = Vec::new();
        for i in 1..=32 {
            let mut face = q["surfaces"][0].clone();
            face["surfaceId"] = json!(format!("S{i}"));
            face["gapMm"] = json!(1.);
            if i > 1 {
                face["aperture"]["outerRadiusMm"] = json!(6.);
            }
            surfaces.push(face);
        }
        q["surfaces"] = Value::Array(surfaces);
        for n in [17, 21, 32] {
            // Only the last column is nonzero, including the single-wide tail.
            let mut keys: Vec<_> = (1..n).map(|i| format!("S{i}.gap")).collect();
            keys.push("pupil.radius".into());
            q["gradient"] = json!({"mode":"adRequired","variables":keys});
            let input = vec![q.clone(); 8];
            let (want, _, _) = spot_batch(&input, None);
            assert_eq!(want[0]["ok"], true, "{:?}", want[0]["error"]);
            let (out, used) = spot_batch_with_trace(
                &input,
                None,
                Some(|_, uv, faces, stop, cols| {
                    assert_eq!((faces, stop), (32, 0));
                    let rays = 4096;
                    let mut a = vec![0.; rays * (6 + 2 * cols)];
                    for i in 0..rays {
                        a[i] = 1.;
                        a[4 * rays + i] = 1.;
                        for j in 0..2 {
                            let v = uv[(i % 512) * 2 + j];
                            a[(1 + j) * rays + i] = v;
                            a[(4 + 2 * cols + j) * rays + i] = v / 4.;
                        }
                    }
                    a[(5 + 2 * cols) * rays + 7] = f64::NAN;
                    Ok(a)
                }),
            );
            // One invalid derivative means all passes for this ray run on CPU.
            assert_eq!(used.traced, 8 * 511 - 1);
            assert_eq!(used.differentiated, used.traced);
            for (actual, reference) in out.iter().zip(want) {
                assert_eq!(actual["result"]["rows"], reference["result"]["rows"]);
            }
        }
    }
    #[test]
    #[cfg(feature = "native-rayon")]
    fn device_trace_retries_invalid_samples_and_ignores_unverified_batches() {
        use super::device::{spot_batch, spot_batch_with_trace, SpotTrace};
        let mut q = plate();
        q["gradient"] = json!({"mode":"adRequired","variables":["pupil.radius"]});
        q["rayNormal"] = json!(true);
        q["returnRays"] = json!(false);
        q["field"] = json!({"kind":"parallel","direction":[0.,0.,1.]});
        q["rayCount"] = json!(512);
        let input = vec![q; 8];
        let (want, _, _) = spot_batch(&input, None);
        assert_eq!(want[0]["ok"], true, "{:?}", want[0]["error"]);
        let bad: [SpotTrace; 4] = [
            |_, _, _, _, _| Err("offline".into()),
            |_, _, _, _, _| Ok(vec![]),
            |_, _, _, _, _| Ok(vec![f64::NAN; 8 * 4096]),
            |_, _, _, _, _| Ok(vec![1.; 8 * 4096]),
        ];
        for run in bad {
            let (out, counts) = spot_batch_with_trace(&input, None, Some(run));
            assert_eq!(out, want);
            assert_eq!(
                (counts.aimed, counts.traced, counts.differentiated),
                (0, 0, 0)
            );
        }
        let (out, counts) = spot_batch_with_trace(
            &input,
            None,
            Some(|a, uv, faces, stop, cols| {
                assert_eq!((a.len(), uv.len(), faces, stop, cols), (160, 1024, 1, 0, 1));
                let n = 4096;
                let mut result = vec![0.; n * 8];
                for i in 0..n {
                    let j = (i % 512) * 2;
                    result[i] = 1.;
                    result[n + i] = uv[j];
                    result[2 * n + i] = uv[j + 1];
                    result[4 * n + i] = 1.;
                    result[6 * n + i] = uv[j] / 4.;
                    result[7 * n + i] = uv[j + 1] / 4.;
                }
                // Corrupt one tangent, one residual and one final witness field.
                // Retry the same indices in the nominal pass and replay.
                result[6 * n + 4] = f64::NAN;
                result[3 * n + 23] = 0.02;
                result[(n - 512)..n].fill(-1.);
                Ok(result)
            }),
        );
        assert_eq!(counts.traced, 7 * 511 - 2);
        assert_eq!(counts.differentiated, counts.traced);
        for (a, b) in out.iter().zip(want) {
            for k in [
                "passed",
                "blocked",
                "activeSetId",
                "diameterUm",
                "spotRmsUm",
                "rows",
                "rayNormal",
            ] {
                assert_eq!(a["result"][k], b["result"][k], "{k}");
            }
        }
        // Never put a finite difference check, finite object or intermediate
        // target on the centered-sphere fast path.
        for (key, value) in [
            ("targetFace", json!(0)),
            (
                "gradient",
                json!({"mode":"finiteDifferenceCheck","variables":["pupil.radius"]}),
            ),
            ("field", json!({"kind":"object","objectMm":[0.,0.,-30.]})),
        ] {
            let mut other = input.clone();
            for v in &mut other {
                v[key] = value.clone();
            }
            let (reference, _, _) = spot_batch(&other, None);
            assert_eq!(reference[0]["ok"], true, "{key}: {}", reference[0]);
            let (observed, usage) = spot_batch_with_trace(
                &other,
                None,
                Some(|_, _, _, _, _| panic!("unsupported layout")),
            );
            assert_eq!(usage.traced, 0);
            assert_eq!(observed, reference);
        }
    }
    #[test]
    fn off_axis_miss_beyond_the_post_stop_aperture() {
        let mut v = plate();
        v["field"] = json!({"kind":"parallel","direction":[0.,0.45,1.]});
        v["surfaces"][0]["gapMm"] = json!(5.);
        v["surfaces"].as_array_mut().unwrap().push(json!({
            "surfaceId":"back","interaction":"refract","nOut":1.55,
            "aperture":{"outerRadiusMm":3.3},
            "shape":{"version":1,"kind":"graph","base":{"kind":"conic","c":0.17,"k":0.}}
        }));
        let a = evaluate(&v).unwrap();
        assert!(a["blocked"].as_u64().unwrap() > 0);
        assert!(a["passed"].as_u64().unwrap() >= 2);
        v["gradient"] = json!({"mode":"adRequired","variables":["back.base.c"]});
        let b = evaluate(&v).unwrap();
        assert_eq!(a["activeSetId"], b["activeSetId"]);
        assert!(b["rows"][0]["derivatives"][0].is_number());
        v.as_object_mut().unwrap().remove("gradient");
        v["surfaces"][1]["range"] = json!([0., 100.]);
        assert_eq!(super::super::execute(&v)["error"]["code"], "NO_HIT");
        v["surfaces"][1].as_object_mut().unwrap().remove("range");
        v["surfaces"][1].as_object_mut().unwrap().remove("aperture");
        assert_eq!(super::super::execute(&v)["error"]["code"], "NO_HIT");
    }

    // A bounded S1 has the same clear disk as the reference plane. The
    // outer ring aims at real stop coordinates in the shadow of S1.
    fn bounded_stop() -> Value {
        let mut v = plate();
        v["surfaces"][0]["aperture"]["outerRadiusMm"] = json!(2.5);
        v["surfaces"][0]["gapMm"] = json!(5.);
        v["surfaces"][0]["shape"]["base"] = json!({"kind":"conic","c":0.,"k":0.});
        v["surfaces"].as_array_mut().unwrap().push(json!({
            "surfaceId":"S2","interaction":"pass","aperture":{"outerRadiusMm":4.},
            "shape":{"version":1,"kind":"graph","base":{"kind":"plane"}}
        }));
        v["stopSurfaceId"] = json!("S2");
        v
    }

    #[test]
    fn bounded_stop_preserves_every_sample_and_clear_intercept() {
        let mut v = bounded_stop();
        let flat = evaluate(&v).unwrap();
        assert_eq!(
            (flat["passed"].as_u64(), flat["blocked"].as_u64()),
            (Some(5), Some(4))
        );
        for term in [
            json!({"kind":"zernikeRMS","L":2.5,"terms":[{"n":2,"m":0,"a":0.}]}),
            json!({"kind":"chebyshev","Lx":2.5,"Ly":2.5,"terms":[{"i":2,"j":1,"a":0.}]}),
            json!({"kind":"qcon","L":2.5,"terms":[{"n":0,"a":0.}]}),
            json!({"kind":"qbfs","L":2.5,"terms":[{"n":0,"a":0.}]}),
            json!({"kind":"q2d","L":2.5,"terms":[{"n":0,"m":1,"component":"cos","a":0.}]}),
            json!({"kind":"nurbsHeight","degreeU":1,"degreeV":1,"U":[0,0,1,1],"V":[0,0,1,1],
                "xmin":-2.5,"xmax":2.5,"ymin":-2.5,"ymax":2.5,"points":[[[0,1],[0,1]],[[0,1],[0,1]]]}),
            json!({"version":1,"kind":"nurbsPatch","degreeU":1,"degreeV":1,"orientation":1,
                "U":[0,0,1,1],"V":[0,0,1,1],
                "points":[[[-2.5,-2.5,0,1],[2.5,-2.5,0,1]],[[-2.5,2.5,0,1],[2.5,2.5,0,1]]]}),
        ] {
            let mut q = v.clone();
            let shape = &mut q["surfaces"][0]["shape"];
            if term["kind"] == "nurbsPatch" {
                *shape = term;
            } else {
                shape["deformations"] = json!([term]);
                shape["deformations"][0]["id"] = json!("d1");
            }
            let answer = evaluate(&q).unwrap();
            assert_eq!(answer["pointCount"], 9);
            assert_eq!(answer["passed"], 5);
            assert_eq!(answer["blocked"], 4);
            close(
                &answer["spotRmsUm"],
                flat["spotRmsUm"].as_f64().unwrap(),
                1e-9,
            );
            for i in 0..9 {
                let xy = &answer["intercepts"][i]["xyMm"];
                let expected = &flat["intercepts"][i]["xyMm"];
                assert_eq!(xy.is_null(), expected.is_null());
                if !xy.is_null() {
                    for j in 0..2 {
                        close(&xy[j], expected[j].as_f64().unwrap(), 1e-11);
                    }
                }
            }
            // Requesting a chart parameter must exercise the complete
            // bounded intersection and tape even at a zero departure.
            q["gradient"] = json!({"mode":"adRequired","variables":["S1.outerRadius"]});
            let full = evaluate(&q).unwrap();
            assert_eq!(full["passed"], answer["passed"]);
            assert_eq!(full["activeSetId"], answer["activeSetId"]);
            close(
                &full["spotRmsUm"],
                flat["spotRmsUm"].as_f64().unwrap(),
                1e-9,
            );
            q.as_object_mut().unwrap().remove("gradient");
            // A missing surface in the CLEAR aperture is an actual error.
            q["surfaces"][0]["aperture"]["outerRadiusMm"] = json!(5.);
            assert_eq!(evaluate(&q).unwrap_err().code, "AIM_FAILED");
        }
        v["surfaces"][0]["aperture"]["centerMm"] = json!([0., 1.5]);
        v["surfaces"][0]["shape"]["deformations"] =
            json!([{"id":"d1","kind":"zernikeRMS","L":1.,"terms":[{"n":2,"m":0,"a":0.}]}]);
        assert_eq!(evaluate(&v).unwrap_err().code, "AIM_FAILED");
    }

    // The first untraceable sample in this off-axis Cooke start used to
    // be #996. The equivalent XY polynomial is independent of the chart.
    #[test]
    fn cooke_annular_shadow_at_ray_996() {
        let radius = 4.534241601217275;
        let bk7 = 1.5223762897312285;
        let rows = [
            (-0.008, 5., 9., bk7),
            (-1. / 52., 5., 9., 1.),
            (-1. / 24., 3.5, 8., 1.6320778636348956),
            (1. / 21., 2.6, 8., 1.),
            (0., 2.6, radius, 1.),
            (1. / 50., 5., 8., bk7),
            (-1. / 19., 49., 8., 1.),
        ];
        compare_chebyshev(
            cooke_request(rows, 15.452142857, 486.1327),
            0.003,
            996,
            1017,
        );
    }

    // An AL-GN difference probe near the clear rim has a real intercept
    // within the rectangular chart. Dropping the departure there used to
    // make the stop equation jump as ray 902 crossed the circular rim.
    #[test]
    fn cooke_chebyshev_continuity_at_ray_902() {
        let bk7 = 1.5223762897312285;
        let rows = [
            (0.0413313443844902, 4.895056238868649, 9., bk7),
            (-0.01354176839430956, 3.4929366724762874, 9., 1.),
            (
                -0.02911854104291656,
                2.4959070675283432,
                8.,
                1.6320778636348956,
            ),
            (0.03316886602721772, 1.8055059029442477, 8., 1.),
            (0., 1.804057481729714, 4.479755660617736, 1.),
            (0.0138274930565326, 4.700024991508117, 8., bk7),
            (-0.04276681900956629, 43.49928917234292, 8., 1.),
        ];
        compare_chebyshev(
            cooke_request(rows, 18.542571429, 486.1327),
            0.0039609375,
            902,
            985,
        );
    }

    #[test]
    fn stop_equation_retains_the_slope_across_the_chart_edge() {
        let bk7 = 1.5168000345005885;
        let rows = [
            (0.04088602360587342, 4.894831403289182, 9., bk7),
            (-0.013541767872964683, 3.4922254655847187, 9., 1.),
            (
                -0.029118495427278377,
                2.4958554760115326,
                8.,
                1.6200531373031555,
            ),
            (0.03316869909949953, 1.8056652350598708, 8., 1.),
            (0., 1.804296101301617, 4.479921969183839, 1.),
            (0.013827498563447798, 4.700107295438007, 8., bk7),
            (-0.042767457694932634, 43.49898919960975, 8., 1.),
        ];
        let lens = cooke_request(rows, 18.542571429, 587.5618);
        compare_chebyshev(lens, 0.004546875000000001, 891, 986);
    }

    #[test]
    fn qcon_shadow_matches_the_radial_fourth_power() {
        let radius = 4.534241601217275;
        let bk7 = 1.5223762897312285;
        let rows = [
            (1. / 32., 5., 9., bk7),
            (-1. / 52., 5., 9., 1.),
            (-1. / 24., 3.5, 8., 1.6320778636348956),
            (1. / 21., 2.6, 8., 1.),
            (0., 2.6, radius, 1.),
            (1. / 50., 5., 8., bk7),
            (-1. / 19., 49., 8., 1.),
        ];
        let lens = cooke_request(rows, 18.542571429, 486.1327);
        let bounded = json!({"id":"d1","kind":"qcon","L":9.,"terms":[{"n":0,"a":0.003}]});
        let polynomial =
            json!({"id":"d1","kind":"radial","terms":[{"p":4,"a":0.003/9_f64.powi(4)}]});
        compare_cooke_spot(lens, bounded, polynomial, 675, 855);
    }

    #[test]
    fn rim_disk_normalization_matches_the_unbounded_defocus_polynomial() {
        // The projected S1 rim has r=L=9. Its computed normalized r² can
        // occasionally exceed one by a few ulps while aiming at the stop.
        let bk7 = 1.5223762897312285;
        let rows = [
            (1. / 32., 5., 9., bk7),
            (-1. / 52., 5., 9., 1.),
            (-1. / 24., 3.5, 8., 1.6320778636348956),
            (1. / 21., 2.6, 8., 1.),
            (0., 2.6, 4.534241601217275, 1.),
            (1. / 50., 5., 8., bk7),
            (-1. / 19., 49., 8., 1.),
        ];
        let v = cooke_request(rows, 21.633, 486.1327);
        let a = 0.003 * 3_f64.sqrt();
        let disk = json!({"id":"d1","kind":"zernikeRMS","L":9.,
            "terms":[{"n":2,"m":0,"a":0.003}]});
        let xy = json!({"id":"d1","kind":"xy","Lx":9.,"Ly":9.,
            "terms":[{"i":2,"j":0,"a":2.*a},{"i":0,"j":2,"a":2.*a},{"i":0,"j":0,"a":-a}]});
        compare_cooke_spot(v, disk, xy, 689, 713);
    }

    #[test]
    fn rim_enclosure_converges_for_a_nearly_tangent_q2d_shadow() {
        // This SQP candidate needs more than eight interval contractions
        // to prove that ray 575 misses the first clear aperture. Compare to
        // the same m=1,n=0 graph with its chart radius and amplitude doubled.
        let bk7 = 1.5223762897312285;
        let rows = [
            (0.049999994720752346, 5.999999854304438, 9., bk7),
            (-0.013451028697881773, 2.7083189609785925, 9., 1.),
            (
                -0.03961981467973866,
                3.499999969791175,
                8.,
                1.6320778636348956,
            ),
            (0.04752601522212772, 2.599999960229982, 8., 1.),
            (0., 1.0873464352198277, 4.423005753263784, 1.),
            (0.01956836645660707, 3.40002081632344, 8., bk7),
            (-0.05263148032035457, 40.97162809865959, 8., 1.),
        ];
        let v = cooke_request(rows, 21.633, 486.1327);
        let q = |scale: f64| {
            json!({"id":"d1","kind":"q2d","L":9.*scale,
            "terms":[{"n":0,"m":1,"component":"cos","a":-0.0001706943783190359*scale}]})
        };
        compare_cooke_spot(v, q(1.), q(2.), 575, 835);
    }

    // With 40 iterations the spherical S1 solution gives a caustic in the
    // extrapolated stop map. Rays 995..=1001 have crossed the first rim
    // long before the fold. Direct sphere intersections and Snell refraction
    // give 760 clear rays. The reference derivative uses centred differences
    // of the same 760 intercepts at steps 2e-7 and 1e-7 inverse mm.
    #[test]
    fn outer_stop_fold_requires_a_real_aperture_miss() {
        let bk7 = 1.5223762897312285;
        let rows = [
            (0.04958837354307738, 5.9999718677743985, 9., bk7),
            (-0.011665997210605428, 3.2801680377205695, 9., 1.),
            (
                -0.03740660083896902,
                3.496219050890974,
                8.,
                1.6320778636348956,
            ),
            (0.04163754106048563, 2.599997140931162, 8., 1.),
            (0., 1.4367799828250067, 4.289539151251437, 1.),
            (0.015653288995337352, 3.4000000053022146, 8., bk7),
            (-0.050307594242832064, 39.38902936142828, 8., 1.),
        ];
        let mut v = cooke_request(rows, 21.633, 486.1327);
        let plain = evaluate(&v).unwrap();
        assert_eq!(plain["passed"], 760);
        assert_eq!(plain["blocked"], 264);
        assert_eq!(plain["failed"], 0);
        for id in 995..=1001 {
            assert!(plain["intercepts"][id]["xyMm"].is_null());
        }
        close(&plain["spotRmsUm"], 49.53966728091566, 1e-7);
        v["gradient"] = json!({"mode":"adRequired","variables":["S1.base.c"]});
        let ad = evaluate(&v).unwrap();
        assert_eq!(ad["activeSetId"], plain["activeSetId"]);
        close(&ad["rows"][0]["derivatives"][0], 81195.771, 0.002);
        // Removing the physical obstruction must not turn a true aiming
        // failure into a vignetted or transmitted sample.
        for i in 0..4 {
            v["surfaces"][i]["aperture"]["outerRadiusMm"] = json!(16.);
        }
        assert_eq!(evaluate(&v).unwrap_err().code, "AIM_FAILED");
    }

    #[test]
    fn folded_shadow_has_no_spot_weight_or_derivative_and_respects_explicit_range() {
        // Synthetic two-group front assembly. A parallel pencil at
        // tan(theta)=0.32 is obscured before the stop map folds.
        let mut v = plate();
        let surfaces = [
            (0.0366, 5.3, 16., 1.52),
            (0.0116, 0.5, 15.2, 1.),
            (0.0503, 4.9, 12.8, 1.63),
            (0.0019, 2.2, 12.9, 1.62),
            (0.0621, 10.25, 12.9, 1.),
        ];
        let mut faces: Vec<_> = surfaces
            .iter()
            .enumerate()
            .map(|(i, (c, g, a, n))| {
                json!({"shape":{"kind":"graph","version":1,"base":{"kind":"conic","c":c,"k":0}},
                "surfaceId":format!("e{i}"),"gapMm":g,"aperture":{"outerRadiusMm":a},
                "interaction":"refract","nOut":n})
            })
            .collect();
        faces.push(json!({"surfaceId":"iris","interaction":"pass","shape":{
            "kind":"graph","version":1,"base":{"kind":"plane"}},"gapMm":10,
            "aperture":{"outerRadiusMm":10.8}}));
        v["surfaces"] = Value::Array(faces);
        v["field"] = json!({"kind":"parallel","direction":[0,0.32,1]});
        v["originZMm"] = json!(-22.);
        v["detectorZMm"] = json!(0.);
        v["stopSurfaceId"] = json!("iris");
        v["pupilRadiusMm"] = json!(10.8);
        v["ringCount"] = json!(10);
        v["rayCount"] = json!(64);
        let mut layout = v.clone();
        layout["op"] = json!("traceLayout");
        layout["layoutFields"] = json!([v["field"]]);
        layout["layoutPoints"] = json!([[0, 0], [0, -0.32], [0, -0.88], [0, -0.9]]);
        layout["layoutFaces"] = json!([]);
        let drawing = super::super::execute(&layout);
        let a = &drawing["result"];
        assert_eq!(a["diagnostics"], json!([]), "{drawing}");
        assert_eq!(a["blocked"], 2);
        for sample in a["blockedRays"].as_array().unwrap() {
            assert_eq!(sample["blockedAt"], "e0");
            assert_eq!(sample["frontShadow"], true);
            assert!(sample["stopResidualMm"].is_null());
        }
        layout["surfaces"][3]["range"] = json!([0, 100000]);
        let strict = super::super::execute(&layout);
        assert_eq!(strict["result"]["blocked"], 0);
        assert_eq!(strict["result"]["diagnostics"].as_array().unwrap().len(), 2);

        let curvature = |delta: f64| {
            let mut q = v.clone();
            q["surfaces"][0]["shape"]["base"]["c"] = json!(0.0366 + delta);
            let plain = evaluate(&q).unwrap();
            assert_eq!(plain["passed"], 40);
            assert_eq!(plain["aiming"]["frontShadows"], 1);
            plain["spotRmsUm"].as_f64().unwrap()
        };
        let h = 1e-7;
        let fd = (curvature(h) - curvature(-h)) / (2. * h);
        v["gradient"] = json!({"mode":"adRequired","variables":["e0.base.c"]});
        let (book, spot) = compile(&v).unwrap();
        let mut tape = Tape::default();
        spot.run(&book.values::<0>(), &mut tape).unwrap();
        assert_eq!(tape.clipped_spots.len(), 24);
        assert!(tape.clipped_spots.windows(2).all(|p| p[0] < p[1]));
        assert!(!tape.clipped_spots.contains(&0));
        let ad = evaluate(&v).unwrap();
        assert_eq!(ad["passed"], 40);
        close(&ad["rows"][0]["derivatives"][0], fd, 0.005);
    }

    fn cooke_request(rows: [(f64, f64, f64, f64); 7], field: f64, wavelength: f64) -> Value {
        let mut v = plate();
        let radius = rows[4].2;
        v["pupilRadiusMm"] = json!(radius);
        v["wavelengthNm"] = json!(wavelength);
        v["originZMm"] = json!(-10.);
        v["field"] = json!({"kind":"imageHeight","xyMm":[0.,field]});
        v["stopSurfaceId"] = json!("S5");
        v["rayCount"] = json!(1024);
        v["ringCount"] = json!(10);
        v["detectorZMm"] = json!(0.);
        v["surfaces"]=Value::Array(rows.iter().enumerate().map(|(i,&(c,g,r,n))| {
            let mut f=json!({"surfaceId":format!("S{}",i+1),"gapMm":g,"aperture":{"outerRadiusMm":r},
                "interaction":"pass","shape":{"kind":"graph","version":1,"base":{"kind":"conic","c":c,"k":0.}}});
            if i!=4 {f["interaction"]=json!("refract");f["nOut"]=json!(n);}
            f
        }).collect());
        v
    }

    fn compare_chebyshev(v: Value, a: f64, shadow: usize, passed: usize) {
        let bounded = json!({"id":"d1","kind":"chebyshev",
            "Lx":9.,"Ly":9.,"terms":[{"i":2,"j":1,"a":a}]});
        // T2(u)T1(v) = (2u^2-1)v. No finite rectangular chart for XY.
        let polynomial = json!({"id":"d1","kind":"xy",
            "Lx":9.,"Ly":9.,"terms":[{"i":2,"j":1,"a":2.*a},{"i":0,"j":1,"a":-a}]});
        compare_cooke_spot(v, bounded, polynomial, shadow, passed);
    }

    fn compare_cooke_spot(
        mut v: Value,
        bounded: Value,
        polynomial: Value,
        shadow: usize,
        passed: usize,
    ) {
        v["surfaces"][0]["shape"]["deformations"] = json!([bounded]);
        let r = evaluate(&v).unwrap();
        v["gradient"] = json!({"mode":"adRequired","variables":["S1.base.c"]});
        let ad = evaluate(&v).unwrap();
        v["surfaces"][0]["shape"]["deformations"] = json!([polynomial]);
        let reference = evaluate(&v).unwrap();
        assert_eq!(r["pointCount"], 1024);
        assert_eq!(r["passed"], passed);
        assert_eq!(r["blocked"], 1024 - passed);
        assert_eq!(r["failed"], 0);
        assert_eq!(r["intercepts"][shadow]["id"], shadow);
        assert!(r["intercepts"][shadow]["xyMm"].is_null());
        assert_eq!(ad["activeSetId"], reference["activeSetId"]);
        close(
            &ad["rows"][0]["derivatives"][0],
            reference["rows"][0]["derivatives"][0].as_f64().unwrap(),
            1e-6,
        );
        assert_eq!(r["activeSetId"], reference["activeSetId"]);
        close(
            &r["spotRmsUm"],
            reference["spotRmsUm"].as_f64().unwrap(),
            1e-7,
        );
    }

    #[test]
    fn bounded_stop_nonzero_sag_and_derivative_replay() {
        let mut v = bounded_stop();
        v["surfaces"][0]["interaction"] = json!("refract");
        v["surfaces"][0]["nOut"] = json!(1.5);
        v["surfaces"][0]["shape"]["deformations"] = json!([{
            "id":"d1","kind":"zernikeRMS","L":3.,"terms":[{"n":2,"m":0,"a":0.002}]
        }]);
        v["field"] = json!({"kind":"imageHeight","xyMm":[0.05,0.4]});
        let r = evaluate(&v).unwrap();
        assert_eq!(r["blocked"], 4);
        crate::surface_v1::shape::tests::check_gradients(
            &mut v,
            [
                "S1.base.c",
                "S1.d1.zernikeRMS.2.0",
                "S1.gap",
                "pupil.radius",
            ]
            .map(str::to_owned)
            .to_vec(),
            vec![0.01, 0.01, 1., 1.],
            &["spotRmsUm"],
        );
    }

    #[test]
    fn annular_includes_centre_and_all_rim_hits() {
        let mut v = plate();
        let r = evaluate(&v).unwrap();
        assert_eq!(r["passed"], 9);
        assert_eq!(r["blocked"], 0);
        close(
            &r["spotRmsUm"],
            (4_f64 * (4. + 16.) / 9.).sqrt() * 1000.,
            1e-9,
        );
        close(&r["diameterUm"], 8000., 1e-9);
        v["pattern"] = json!("grid");
        let grid = evaluate(&v).unwrap();
        assert_eq!(grid["passed"], 5);
        assert_eq!(grid["blocked"], 4);
        close(&grid["spotRmsUm"], (64_f64 / 5.).sqrt() * 1000., 1e-9);
    }
    #[test]
    fn exterior_crossing_before_stop_blocks_only_proven_misses() {
        // The extension of the concave entrance face crosses the previous
        // plane outside the glass. The physical aperture (r=2.1) remains
        // downstream. Equal indices make all physical intercepts analytic.
        let mut v = plate();
        v["surfaces"][0]["aperture"]["outerRadiusMm"] = json!(5.);
        v["surfaces"][0]["gapMm"] = json!(0.8);
        v["surfaces"].as_array_mut().unwrap().extend([
            json!({"surfaceId":"edge","shape":{"version":1,"kind":"graph",
                "base":{"kind":"conic","c":-0.2,"k":0.}},"nOut":1.,"interaction":"refract",
                "aperture":{"outerRadiusMm":2.1},"gapMm":2.}),
            json!({"surfaceId":"stop","shape":{"version":1,"kind":"graph","base":{"kind":"plane"}},
                "interaction":"pass","aperture":{"outerRadiusMm":4.}}),
        ]);
        v["stopSurfaceId"] = json!("stop");
        v["pattern"] = json!("grid");
        v["rayCount"] = json!(25);
        let a = evaluate(&v).unwrap();
        assert_eq!(a["passed"], 5);
        assert_eq!(a["blocked"], 20);
        close(&a["spotRmsUm"], 1000. * (16_f64 / 5.).sqrt(), 1e-9);
        // Keep clear samples away from the physical rim for differentiation.
        v["gradient"] = json!({"mode":"adRequired","variables":["pupil.radius"]});
        let ad = evaluate(&v).unwrap();
        close(&ad["rows"][0]["derivatives"][0], 1000. / 5_f64.sqrt(), 1e-8);
        // No extension inside the aperture or when a trace range was requested.
        v["surfaces"][1]["aperture"]["outerRadiusMm"] = json!(4.1);
        assert_eq!(evaluate(&v).unwrap_err().code, "AIM_FAILED");
        v["surfaces"][1]["aperture"]["outerRadiusMm"] = json!(2.1);
        v["surfaces"][1]["range"] = json!([0., 10.]);
        assert_eq!(evaluate(&v).unwrap_err().code, "AIM_FAILED");
    }
    #[test]
    fn physical_clips_and_failed_solves_are_distinct() {
        let mut v = plate();
        v["surfaces"].as_array_mut().unwrap().push(json!({"surfaceId":"S2","shape":{"version":1,"kind":"graph","base":{"kind":"plane"}},"pose":{"originMm":[0,0,10]},"interaction":"pass","aperture":{"outerRadiusMm":3.}}));
        let r = evaluate(&v).unwrap();
        assert_eq!(r["passed"], 5);
        assert_eq!(r["blocked"], 4);
        close(&r["spotRmsUm"], (16_f64 / 5.).sqrt() * 1000., 1e-9);
        v["targetFace"] = json!(0);
        assert_eq!(evaluate(&v).unwrap()["passed"], 9);
        v["surfaces"][0]["aperture"]["innerRadiusMm"] = json!(1.);
        let err = evaluate(&v).unwrap_err();
        assert_eq!(err.code, "REFERENCE_UNAVAILABLE");
        assert_eq!(err.details["surfaceId"], "S1");
        assert_eq!(err.details["rayId"], 0);
        v["rayCount"] = json!(0);
        assert_eq!(evaluate(&v).unwrap_err().code, "INVALID_SHAPE");
    }
    fn example_with_xy() -> Value {
        let mut v = plate();
        v["surfaces"][0]["interaction"] = json!("refract");
        v["surfaces"][0]["nOut"] = json!(1.5);
        v["surfaces"][0]["aperture"]["outerRadiusMm"] = json!(6.);
        v["surfaces"][0]["shape"]["base"] = json!({"kind":"conic","c":0.025,"k":0.});
        v["surfaces"][0]["shape"]["deformations"] =
            json!([{"id":"d1","kind":"xy","Lx":4.,"Ly":4.,"terms":[{"i":2,"j":1,"a":0.02}]}]);
        v["surfaces"][0]["gapMm"] = json!(5.);
        v["surfaces"].as_array_mut().unwrap().push(json!({"surfaceId":"S2","shape":{"version":1,"kind":"graph","base":{"kind":"plane"}},"interaction":"pass","aperture":{"outerRadiusMm":4.5}}));
        v["stopSurfaceId"] = json!("S2");
        v["field"] = json!({"kind":"imageHeight","xyMm":[0.0,1.0]});
        v["rayCount"] = json!(41);
        v["ringCount"] = json!(5);
        v
    }
    #[test]
    fn normal_uses_signed_ray_offsets_and_replays_only_complete_ad_columns() {
        for pattern in ["annular", "grid"] {
            let mut v = example_with_xy();
            v["pattern"] = json!(pattern);
            let paths = [
                "/surfaces/0/shape/base/c",
                "/surfaces/0/gapMm",
                "/pupilRadiusMm",
                "/surfaces/0/shape/deformations/0/terms/0/a",
            ];
            let names = ["S1.base.c", "S1.gap", "pupil.radius", "S1.d1.xy.2.1"];
            let mut ad = v.clone();
            ad["gradient"] = json!({"mode":"adRequired","variables":names});
            let baseline = evaluate(&ad).unwrap();
            assert!(baseline.get("rayNormal").is_none());
            ad["rayNormal"] = json!(true);
            let r = evaluate(&ad).unwrap();
            let normal = r["rayNormal"].as_array().unwrap();
            assert_eq!(normal.len(), 10);
            assert_eq!(r["rows"], baseline["rows"]);
            assert_eq!(r["intercepts"], baseline["intercepts"]);
            let points = |result: &Value| {
                let rays = result["intercepts"].as_array().unwrap();
                let mut offsets = vec![];
                for (i, hit) in rays.iter().enumerate() {
                    let xy = &hit["xyMm"];
                    assert_eq!(xy.is_null(), r["intercepts"][i]["xyMm"].is_null());
                    if !xy.is_null() {
                        for k in 0..2 {
                            offsets.push(
                                1000.
                                    * (xy[k].as_f64().unwrap()
                                        - rays[0]["xyMm"][k].as_f64().unwrap()),
                            );
                        }
                    }
                }
                offsets
            };
            let mut derivatives = vec![];
            for (path, h) in paths.iter().zip([1e-6, 1e-4, 1e-4, 1e-6]) {
                let sample = |delta: f64| {
                    let mut q = v.clone();
                    *q.pointer_mut(path).unwrap() =
                        json!(v.pointer(path).unwrap().as_f64().unwrap() + delta);
                    points(&evaluate(&q).unwrap())
                };
                let diff: Vec<f64> = sample(h)
                    .iter()
                    .zip(sample(-h))
                    .map(|(p, m)| (p - m) / (2. * h))
                    .collect();
                derivatives.push(diff);
            }
            let passed = r["passed"].as_f64().unwrap();
            assert_eq!(derivatives[0].len(), 2 * passed as usize);
            let mut k = 0;
            for i in 0..4 {
                for j in 0..=i {
                    let expected = derivatives[i]
                        .iter()
                        .zip(&derivatives[j])
                        .map(|(a, b)| a * b)
                        .sum::<f64>()
                        / passed;
                    let value = normal[k].as_f64().unwrap();
                    assert!(
                        (value - expected).abs() < 2e-6 * expected.abs().max(1.),
                        "{pattern} [{i},{j}] {value} vs {expected}"
                    );
                    k += 1;
                }
            }
            ad["gradient"]["direction"] = json!([1., 0., 0., 1.]);
            assert!(evaluate(&ad).unwrap().get("rayNormal").is_none());
            ad["gradient"] = json!({"mode":"adRequired","variables":[names[3]]});
            let single = evaluate(&ad).unwrap();
            close(&single["rayNormal"][0], normal[9].as_f64().unwrap(), 1e-7);
        }
    }
    #[test]
    fn follows_reaimed_image_height_and_moving_stop() {
        let mut v = example_with_xy();
        for pattern in ["annular", "grid"] {
            v["pattern"] = json!(pattern);
            crate::surface_v1::shape::tests::check_gradients(
                &mut v,
                ["S1.base.c", "S1.gap", "pupil.radius", "S1.d1.xy.2.1"]
                    .map(str::to_owned)
                    .to_vec(),
                vec![0.01, 1., 1., 0.01],
                &["spotRmsUm"],
            );
        }
    }
    #[test]
    fn xy_deformation_reaches_the_spot_image() {
        let mut v = plate();
        v["surfaces"][0]["interaction"] = json!("refract");
        v["surfaces"][0]["nOut"] = json!(1.5);
        let flat = evaluate(&v).unwrap();
        v["surfaces"][0]["shape"]["deformations"] =
            json!([{"id":"d1","kind":"xy","Lx":4.,"Ly":4.,"terms":[{"i":2,"j":1,"a":0.02}]}]);
        let xy = evaluate(&v).unwrap();
        assert_eq!(xy["passed"], 9);
        assert_ne!(flat["spotRmsUm"], xy["spotRmsUm"]);
        assert_ne!(flat["intercepts"][1]["xyMm"], xy["intercepts"][1]["xyMm"]);
        v["pupilRule"]["rings"] = json!(12);
        v["pupilRule"]["spokes"] = json!(80);
        assert_eq!(xy, evaluate(&v).unwrap());
    }
}
