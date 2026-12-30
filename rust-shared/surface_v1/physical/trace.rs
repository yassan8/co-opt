//! A single sequential trace supplies the Jones transfer, path length,
//! throughput, projected point locations and the receiver.
use super::super::{
    aim::{Layout, Solver},
    design::{Book, Tape},
    forward::{dot, values, Dual as D, V},
    intersect::Ray,
    train::{Field, System},
};
use super::{
    invalid, issue, json,
    polarization::{Jones, Operator},
    read,
    sensor::{self, Bin, Sensor},
    source::{self, Mode, Point, Source},
    stats::{self, Moments},
    Issue, Result, Value,
};
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct Hit {
    pub xy: [f64; 2],
    pub direction: [f64; 3],
    pub transfer: Jones,
    pub last: [f64; 3],
    pub phase_mm: f64,
}

struct Scene<'a> {
    sys: &'a System,
    work: &'a [D<4>],
    layout: Layout<'a, 0>,
    field: V<0>,
    source: &'a Source,
    op: Operator,
}

impl Scene<'_> {
    fn ray(
        &self,
        solver: &mut Solver,
        tape: &mut Tape,
        point: Point,
        i: Option<usize>,
        uv: [f64; 2],
    ) -> Result<Ray<0>> {
        let l = &self.layout;
        let r = l.x[self.sys.radius];
        if self.source.mode == Mode::Pupil {
            return solver.launch(l, self.field, uv.map(|u| r * u), tape);
        }
        self.source.ray(point, r.x, i, uv)
    }
    fn trace(&self, ray: Ray<0>, tape: &mut Tape, report: Option<&mut Vec<Value>>) -> Result<Hit> {
        let l = &self.layout;
        let path = self
            .sys
            .follow(l.x, tape, &l.f, l.det, ray, false, true, None, None)?;
        if let Some(face) = path.blocked {
            return Err(issue("VIGNETTED", "Ray blocked by aperture").at("surfaceId", face));
        }
        let xy = path
            .xy
            .ok_or_else(|| issue("NO_HIT", "No sensor intercept"))?
            .map(|q| q.x);
        let transfer = self.op.transfer(
            self.sys,
            &l.f,
            l.det,
            &path,
            values(ray.d),
            self.source.stokes,
            report,
        )?;
        let hit = path
            .tracked
            .last()
            .ok_or_else(|| invalid("Missing last surface"))?;
        let last = values(l.det.local(hit.p));
        // For a single projected object point all rays have a shared
        // phase origin. A tilted collimated source uses its entrance plane.
        let launch =
            if self.source.mode == Mode::Projection || matches!(self.sys.field, Field::Object(_)) {
                0.
            } else {
                l.x[self.sys.index].x * dot(ray.o, ray.d).x
            };
        if !xy.iter().all(|a| a.is_finite()) || !path.opl.x.is_finite() {
            return Err(invalid("Non-finite detector intercept"));
        }
        Ok(Hit {
            xy,
            direction: values(path.dir),
            transfer,
            last,
            phase_mm: launch + hit.opl.x,
        })
    }
    fn probe(&self, point: Point, uv: [f64; 2]) -> Result<Value> {
        let mut solver = Solver::new(self.sys, self.work);
        let mut tape = Tape::values();
        tape.numeric_path = true;
        let mut rows = vec![];
        let r = self.ray(&mut solver, &mut tape, point, None, uv)?;
        let h = self.trace(r, &mut tape, Some(&mut rows))?;
        Ok(
            json!({"uv":uv,"originMm":values(r.o),"incident":values(r.d),"surfaces":rows,
            "sensorMm":h.xy,"exitDirection":h.direction,"polarization":sensor::polar(h.transfer.stokes(self.source.stokes)),
            "jones":h.transfer.json()}),
        )
    }
    fn chunk(&self, from: usize, to: usize, points: &[Point]) -> (usize, Vec<Result<Hit>>) {
        let mut solver = Solver::new(self.sys, self.work);
        let mut tape = Tape::values();
        tape.numeric_path = true;
        let n = self.source.samples;
        let hits = (from..to)
            .map(|idx| {
                let i = idx % n;
                tape.records.clear();
                let r = self.ray(
                    &mut solver,
                    &mut tape,
                    points[idx / n],
                    Some(i),
                    source::pupil(i, n),
                )?;
                self.trace(r, &mut tape, None)
            })
            .collect();
        #[cfg(feature = "native-rayon")]
        let worker = rayon::current_thread_index().unwrap_or(usize::MAX);
        #[cfg(not(feature = "native-rayon"))]
        let worker = usize::MAX;
        (worker, hits)
    }
}

// Keep spectral media tied to the active candidate's rows, including
// optimized glasses. A missing index cannot inherit the primary wavelength.
fn lines(v: &Value) -> Result<Vec<(Value, f64)>> {
    let mut base = v.clone();
    let Some(spectrum) = base.as_object_mut().and_then(|o| o.remove("spectrum")) else {
        return Ok(vec![(base, 1.)]);
    };
    let samples = spectrum
        .as_array()
        .filter(|a| !a.is_empty() && a.len() <= 64)
        .ok_or_else(|| invalid("Expected 1..64 wavelengths"))?;
    let mut out = vec![];
    let mut total = 0.;
    for line in samples {
        let w = line
            .get("weight")
            .map_or(Some(1.), Value::as_f64)
            .filter(|x| *x >= 0. && *x <= 1e12)
            .ok_or_else(|| invalid("Invalid spectral power weight"))?;
        if w == 0. {
            continue;
        }
        total += w;
        let mut q = base.clone();
        q["wavelengthNm"] = line["wavelengthNm"].clone();
        q["nIn"] = line["indices"]["nIn"].clone();
        for face in q["surfaces"]
            .as_array_mut()
            .ok_or_else(|| invalid("Expected a surface list"))?
        {
            if face.get("nOut").is_some() {
                let id = face["surfaceId"]
                    .as_str()
                    .ok_or_else(|| invalid("Missing surfaceId"))?;
                face["nOut"] = line["indices"][id].clone();
            }
        }
        out.push((q, w));
    }
    if total <= 0. {
        return Err(invalid("Zero source spectrum"));
    }
    for (_, weight) in &mut out {
        *weight /= total;
    }
    Ok(out)
}
fn loss(e: Issue, losses: &mut BTreeMap<String, usize>) -> Result<()> {
    match e.code {
        "VIGNETTED"
        | "TOTAL_INTERNAL_REFLECTION"
        | "EVANESCENT_ORDER"
        | "GRAZING_ORDER"
        | "NO_HIT"
        | "AIM_FAILED"
        | "NO_INTERSECTION"
        | "OUTSIDE_DOMAIN" => {
            let id = e
                .details
                .get("surfaceId")
                .and_then(Value::as_str)
                .unwrap_or("ray");
            *losses.entry(format!("{} / {id}", e.code)).or_default() += 1;
            Ok(())
        }
        _ => Err(e),
    }
}
pub fn api(v: &Value) -> Result<Value> {
    let mut source: Source = v.get("emitter").map(read).transpose()?.unwrap_or_default();
    source.prepare()?;
    let sensor: Sensor = v.get("sensor").map(read).transpose()?.unwrap_or_default();
    sensor.check()?;
    let include_maps = v.get("summaryOnly") != Some(&Value::Bool(true));
    // Applying a draft checks the user's exact workload, spectrum and point.
    // Avoid tracing millions of rays just to validate the saved settings.
    let validate = v.get("validateOnly") == Some(&Value::Bool(true));
    let probe: [f64; 2] = v.get("probe").map(read).transpose()?.unwrap_or([0., 0.]);
    if probe[0].hypot(probe[1]) > 1. + 1e-10 {
        return Err(invalid("Probe lies outside the unit pupil"));
    }
    let points = source.points()?;
    let line_count = v["spectrum"].as_array().map_or(1, Vec::len);
    if points
        .len()
        .saturating_mul(source.samples)
        .saturating_mul(line_count)
        > 4_194_304
    {
        return Err(invalid(
            "Reduce source samples, wavelengths or number of pattern points (4194304 rays per job)",
        ));
    }
    let mut light = if v["op"] == "lightTrace" {
        Some(super::light::Study::new(
            v,
            &sensor,
            include_maps && !validate,
        )?)
    } else {
        None
    };
    let mut port_rays = 0usize;
    let mut bins = vec![
        Bin::default();
        if light.is_some() {
            0
        } else {
            sensor.bins_x * sensor.bins_y
        }
    ];
    let mut taps = vec![Moments::default(); points.len()];
    let mut plane = Moments::default();
    let mut active = Moments::default();
    let mut losses = BTreeMap::new();
    let mut wavelengths = vec![];
    let mut workers = BTreeSet::new();
    let mut launched = 0;
    let mut wave = super::wave::Map::new(v, source.coherent(), source.samples, line_count)?;
    let selected = wave.as_ref().and_then(|m| m.point_number());
    if selected.is_some() && source.mode != Mode::Projection {
        return Err(invalid("Select a pattern point only in projection mode"));
    }
    let point = if let Some(number) = selected {
        *points
            .iter()
            .find(|p| p.id + 1 == number)
            .ok_or_else(|| invalid("The selected pattern point is dark or out of range"))?
    } else {
        *points
            .iter()
            .min_by(|a, b| a.xy[0].hypot(a.xy[1]).total_cmp(&b.xy[0].hypot(b.xy[1])))
            .unwrap()
    };
    let apodization = if validate {
        None
    } else {
        source.gaussian_weights()
    };
    let mut probes = vec![];
    let mut pupil_samples = vec![];
    for (mut q, weight) in lines(v)? {
        if source.mode != Mode::Pupil {
            q["field"] = json!({"kind":"parallel","direction":[0.,0.,1.]});
            if q["pupilRule"]["domain"] == "stop" {
                q["pupilRule"]["domain"] = json!("entrance");
                for k in ["stopSurfaceId", "stopCenterMm"] {
                    q.as_object_mut().unwrap().remove(k);
                }
            }
        }
        let mut b = Book::default();
        let sys = System::read(&mut b, &q)?;
        let nm = sys.wavelength;
        let x = b.values::<0>();
        let work = b.values::<4>();
        let mut layout = Layout::new(&sys, &x);
        // Chief-ray aiming is defined at the prescribed image, before
        // receiver offsets; moving a detector must not steer source rays.
        let field = Solver::new(&sys, &work).field(&layout, &mut Tape::values())?;
        layout.det = sensor.detector(layout.det);
        if let Some(study) = &mut light {
            let vertex = layout
                .f
                .last()
                .ok_or_else(|| invalid("co-light requires an exit surface"))?;
            study.set_vertex(values(layout.det.local(vertex.origin)))?;
        }
        let s = Scene {
            sys: &sys,
            layout,
            field,
            source: &source,
            work: &work,
            op: Operator::new(&sys, &x)?,
        };

        if validate {
            sensor.electrons_per_mw(nm)?;
            continue;
        }
        let test = if light.is_some() {
            Value::Null
        } else {
            s.probe(point, probe).unwrap_or_else(|e| json!({"issue":e}))
        };
        let mut pupil = Vec::new();
        let electrons = sensor.electrons_per_mw(nm)?;
        let mut one = Moments::default();
        let mut capture = Moments::default();
        let count = points.len() * source.samples;
        launched += count;
        // Batches bound memory. Chunks are always reduced in ray order,
        // so a merit evaluation has no dependence on Rayon scheduling.
        const BATCH: usize = 8192;
        const LANE: usize = 256;
        for first in (0..count).step_by(BATCH) {
            let last = (first + BATCH).min(count);
            let ranges = (first..last).step_by(LANE).collect::<Vec<_>>();
            let trace = |&i: &usize| s.chunk(i, (i + LANE).min(last), &points);
            #[cfg(feature = "native-rayon")]
            let chunks = if ranges.len() > 1 {
                use rayon::prelude::*;
                ranges.par_iter().map(trace).collect::<Vec<_>>()
            } else {
                ranges.iter().map(trace).collect()
            };
            #[cfg(not(feature = "native-rayon"))]
            let chunks = ranges.iter().map(trace).collect::<Vec<_>>();
            for (start, (worker, hits)) in ranges.into_iter().zip(chunks) {
                if worker != usize::MAX {
                    workers.insert(worker);
                }
                for (j, r) in hits.into_iter().enumerate() {
                    let idx = start + j;
                    let p = idx / source.samples;
                    let hit = match r {
                        Ok(h) => h,
                        Err(e) => {
                            loss(e, &mut losses)?;
                            continue;
                        }
                    };
                    let intensity = apodization.as_ref().map_or(1., |w| w[idx % source.samples]);
                    let fraction = points[p].fraction * weight * intensity / source.samples as f64;
                    let raw = hit.transfer.stokes(source.stokes);
                    let stokes = raw.map(|val| val * fraction * source.power_mw);
                    if let Some(study) = &mut light {
                        study.push(&hit, stokes[0], electrons, &sensor, nm, idx)?;
                        port_rays += 1;
                        continue;
                    }
                    let xy = hit.xy;
                    plane.add(xy, stokes, sensor.frequency_lp_mm);
                    one.add(xy, stokes, sensor.frequency_lp_mm);
                    let cell = sensor.index(xy, hit.direction[2]);
                    if include_maps && wavelengths.is_empty() && idx % count.div_ceil(2048) == 0 {
                        let uv = source::pupil(idx % source.samples, source.samples);
                        pupil_samples.push(json!({"uv":uv,"xy":xy,"stokes":raw,"point":points[p].id,"received":cell.is_some()}));
                    }
                    if let Some(k) = cell {
                        let bin = &mut bins[k];
                        bin.count += 1;
                        for (dst, s) in bin.s.iter_mut().zip(stokes) {
                            *dst += s;
                        }
                        bin.electrons += electrons * stokes[0];
                        active.add(xy, stokes, sensor.frequency_lp_mm);
                        capture.add(xy, stokes, sensor.frequency_lp_mm);
                        taps[p].add(xy, stokes, sensor.frequency_lp_mm);
                    }
                    if wave.is_some() && points[p].id == point.id {
                        // Pattern points are mutually incoherent. This is
                        // the relative PSF of one point (no pattern weighting).
                        let mut hit = hit;
                        if apodization.is_some() {
                            let amplitude = num_complex::Complex64::new(intensity.sqrt(), 0.);
                            hit.transfer = hit.transfer.scale(amplitude, amplitude);
                        }
                        pupil.push(hit);
                    }
                }
            }
        }
        if let Some(study) = &mut light {
            study.finish_line(nm, source.power_mw * weight);
            continue;
        }
        if let Some(map) = wave.as_mut() {
            let n = x[sys
                .faces
                .iter()
                .rev()
                .find_map(|f| f.nout)
                .unwrap_or(sys.index)]
            .x;
            map.line(&pupil, nm, n, weight, &test, source.stokes, source.samples)?;
        }
        probes.push(test);
        wavelengths.push(json!({"wavelengthNm":nm,"weight":weight,"qe":sensor.quantum_efficiency(nm)?,
            "launched":count,"passed":one.count,"detected":capture.count,
            "transmission":one.stokes[0]/(weight*source.power_mw),
            "efficiency":capture.stokes[0]/(weight*source.power_mw),
            "polarization":sensor::polar(capture.stokes),"plane":one.json(&sensor),"received":capture.json(&sensor)}));
    }
    if validate {
        return Ok(json!({"validated":true}));
    }
    if let Some(study) = light {
        let mut result = study.report(source.power_mw, &sensor);
        result["launched"] = json!(launched);
        result["passed"] = json!(port_rays);
        result["losses"] = json!(losses);
        result["rayonWorkers"] = json!(workers.len());
        return Ok(result);
    }
    let missed = plane.count - active.count;
    let mut response = json!({
        "inputMw":source.power_mw,"launched":launched,"passed":plane.count,"detected":active.count,
        "outsideSensor":missed,"losses":losses,"rayonWorkers":workers.len(),
        "transmission":plane.stokes[0]/source.power_mw,"efficiency":active.stokes[0]/source.power_mw,
        "plane":plane.json(&sensor),"received":active.json(&sensor),"sensor":sensor::report(&sensor,&bins,include_maps),
        "spectrum":wavelengths,"probes":probes,"raySamples":pupil_samples
    });
    if let Some(map) = wave {
        response["waveMap"] = map.finish(include_maps, sensor.frequency_lp_mm);
        if source.mode == Mode::Projection {
            response["waveMap"]["pointNumber"] = json!(point.id + 1);
            response["waveMap"]["objectMm"] = json!(point.xy);
            response["waveMap"]["pointFraction"] = json!(point.fraction);
        }
        if apodization.is_some() {
            response["waveMap"]["gaussianPupilRadii"] = json!(2.5);
        }
    }
    if source.mode == Mode::Projection {
        response["projection"] = stats::projection(&source, &points, &taps, &sensor);
    }
    Ok(response)
}
