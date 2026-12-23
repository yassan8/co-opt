//! Accelerator options for the same physical stop equation. One dispatch
//! for aligned spherical systems. Seed-only adapters still use host verification.
mod bundle;
pub(super) use bundle::Samples;
pub use bundle::SpotTrace;

#[derive(Debug, Default)]
pub struct SpotCounts {
    pub workers: usize,
    pub aimed: usize,
    pub traced: usize,
    pub differentiated: usize,
    pub reference_fields: usize,
}
use super::*;
use crate::optimizer_spot::AimBatch;
use crate::surface_v1::{aim::Prefix, forward::values};
use rayon::prelude::*;

type Job = Result<(Book, Spot)>;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
pub(super) struct Workers(Vec<AtomicBool>);
impl Workers {
    pub(super) fn observe(&self) {
        if let Some(i) = rayon::current_thread_index() {
            self.0[i].store(true, Ordering::Relaxed);
        }
    }
}

fn train(layout: &Layout<0>) -> Option<Vec<f64>> {
    Prefix::new(layout)?.spherical()
}
struct Group {
    rows: Vec<f64>,
    inputs: Vec<f64>,
    jobs: Vec<(usize, usize)>,
}

fn predict(jobs: &mut [Job], device: AimBatch) {
    let mut groups: Vec<Group> = Vec::new();
    for (index, job) in jobs.iter().enumerate() {
        let Ok((book, spot)) = job else { continue };
        let sys = &spot.sys;
        let x = book.values::<0>();
        let layout = Layout::new(sys, &x);
        let Some(rows) = train(&layout) else { continue };
        let work = book.values::<4>();
        let mut solver = Solver::new(sys, &work);
        let Ok(dir) = solver.field(&layout, &mut Tape::values()) else {
            continue;
        };
        let [dx, dy, dz] = values(dir);
        if dz <= 1e-8 {
            continue;
        }
        let stop = sys.stop.as_ref().unwrap();
        let z = layout.plane.origin[2].x;
        let gap = layout.f[stop.at].origin[2].x - z;
        // Equality includes each vertex, curvature and refractive index ratio.
        // Never combine different wavelengths just because the lens IDs match.
        let group = match groups.iter_mut().find(|g| g.rows == rows) {
            Some(g) => g,
            None => {
                groups.push(Group {
                    rows,
                    inputs: vec![],
                    jobs: vec![],
                });
                groups.last_mut().unwrap()
            }
        };
        group.jobs.push((index, spot.offsets.len() / 2));
        for uv in spot.offsets.chunks_exact(2) {
            let tx = x[stop.center[0]].x + uv[0];
            let ty = x[stop.center[1]].x + uv[1];
            group.inputs.extend([
                tx - dx * gap / dz,
                ty - dy * gap / dz,
                z,
                tx,
                ty,
                dx,
                dy,
                dz,
                1e-8,
            ]);
        }
    }
    for group in groups {
        let count = group.inputs.len() / 9;
        if count < 4096 || !group.inputs.iter().all(|v| v.is_finite()) {
            continue;
        }
        let Ok(seeds) = device(&group.rows, &group.inputs) else {
            continue;
        };
        if seeds.len() != 3 * count {
            continue;
        }
        let mut at = 0;
        for (index, len) in group.jobs {
            if let Ok((_, spot)) = &mut jobs[index] {
                spot.seeds = seeds[at..at + 3 * len].to_vec();
            }
            at += 3 * len;
        }
    }
}

/// Parallel, ordered batch for the Desktop host. Return the actual CPU
/// worker count and number of verified device predictions.
pub fn spot_batch(requests: &[Value], device: Option<AimBatch>) -> (Vec<Value>, usize, usize) {
    let (out, counts) = spot_batch_with_trace(requests, device, None);
    (out, counts.workers, counts.aimed)
}

pub fn spot_batch_with_trace(
    requests: &[Value],
    device: Option<AimBatch>,
    trace: Option<SpotTrace>,
) -> (Vec<Value>, SpotCounts) {
    spot_batch_with_reference(requests, device, trace, false)
}

// Axis symmetry makes some derivatives almost cancel. Keep a CPU reference
// for those columns in the same batch, before the SQP solve amplifies roundoff.
// This changes dispatch only: the same samples, variables and weights are used.
fn axial_derivative(q: &Value) -> bool {
    if q["gradient"].is_null() {
        return false;
    }
    let f = &q["field"];
    let xy = match f["kind"].as_str() {
        Some("imageHeight") => &f["xyMm"],
        Some("parallel") => &f["direction"],
        _ => return false,
    };
    xy[0].as_f64() == Some(0.) && xy[1].as_f64() == Some(0.)
}

#[cfg(test)]
#[test]
fn only_axial_derivatives_use_the_reference_path() {
    use serde_json::json;
    let mut q = json!({"field":{"kind":"imageHeight","xyMm":[0.,0.]}});
    assert!(!axial_derivative(&q));
    q["gradient"] = json!({"mode":"forward"});
    assert!(axial_derivative(&q));
    q["field"] = json!({"kind":"parallel","direction":[0.,0.,1.]});
    assert!(axial_derivative(&q));
    q["field"]["direction"][1] = json!(1e-12);
    assert!(!axial_derivative(&q));
}

pub fn spot_batch_with_reference(
    requests: &[Value],
    device: Option<AimBatch>,
    trace: Option<SpotTrace>,
    axial_reference: bool,
) -> (Vec<Value>, SpotCounts) {
    run_batch(requests, device, trace, axial_reference, false)
}

/// Optional coordinate output is enabled by the host, never by an operand
/// in the design. Keep optimization and CLI responses scalar by default.
pub fn spot_diagram_batch(
    requests: &[Value],
    device: Option<AimBatch>,
    trace: Option<SpotTrace>,
) -> (Vec<Value>, SpotCounts) {
    run_batch(requests, device, trace, false, true)
}

fn run_batch(
    requests: &[Value],
    device: Option<AimBatch>,
    trace: Option<SpotTrace>,
    axial_reference: bool,
    diagram: bool,
) -> (Vec<Value>, SpotCounts) {
    let size = requests
        .iter()
        .map(|q| q["rayCount"].as_u64().unwrap_or(0).min(1_048_577))
        .sum::<u64>();
    let eligible = (device.is_some() || trace.is_some())
        && (4096..=524288).contains(&size)
        && requests.len() <= 24
        && requests.iter().all(|q| {
            q["version"] == 1
                && q["op"] == "spotRequirement"
                && q["gradient"]["mode"] != "finiteDifferenceCheck"
        });
    let workers = Arc::new(Workers(
        (0..rayon::current_num_threads())
            .map(|_| AtomicBool::new(false))
            .collect(),
    ));
    let process = |(job, q): (Job, &Value)| {
        workers.observe();
        let mut used = SpotCounts::default();
        let result = job.and_then(|(book, mut spot)| {
            spot.workers = Some(Arc::clone(&workers));
            spot.diagram = diagram;
            let out = spot.evaluate(&book, q)?;
            used.aimed = spot.accepted.get();
            if spot.device.is_some() {
                used.traced = used.aimed;
                used.differentiated = spot.differentiated.get();
            }
            Ok(out)
        });
        (super::super::response(result), used)
    };
    let mut reference_fields = 0;
    let outputs: Vec<_> = if eligible {
        let mut order = (0..requests.len()).collect::<Vec<_>>();
        // Keep the most oblique fields (which often need many backtracks)
        // on the CPU. Overlap their traces with one device dispatch instead
        // of waiting for readback before starting the slow tail.
        let host = if trace.is_some()
            && requests.len() >= 8
            && size >= 8192
            && rayon::current_num_threads() >= 4
        {
            let extent = |i: usize| {
                let f = &requests[i]["field"];
                let v = if f["kind"] == "imageHeight" {
                    &f["xyMm"]
                } else {
                    &f["direction"]
                };
                v[0].as_f64()
                    .unwrap_or(0.)
                    .hypot(v[1].as_f64().unwrap_or(0.))
            };
            order.sort_by(|&i, &j| extent(i).total_cmp(&extent(j)));
            requests.len() / 4
        } else {
            0
        };
        let mut split = order.len() - host;
        if axial_reference {
            order[..split].sort_by_key(|&i| axial_derivative(&requests[i]));
            reference_fields = order[..split]
                .iter()
                .filter(|&&i| axial_derivative(&requests[i]))
                .count();
            split -= reference_fields;
        }
        let (on_device, on_cpu) = order.split_at(split);
        let (mut rows, mut tail) = rayon::join(
            || {
                let inputs = on_device.iter().map(|&i| &requests[i]).collect::<Vec<_>>();
                let mut jobs = inputs.iter().map(|q| compile(q)).collect::<Vec<_>>();
                let handled = trace.is_some_and(|run| bundle::submit(&mut jobs, &inputs, run));
                if !handled {
                    if let Some(seed) = device {
                        predict(&mut jobs, seed);
                    }
                }
                jobs.into_par_iter()
                    .zip(on_device)
                    .map(|(job, &i)| (i, process((job, &requests[i]))))
                    .collect::<Vec<_>>()
            },
            || {
                on_cpu
                    .par_iter()
                    .map(|&i| (i, process((compile(&requests[i]), &requests[i]))))
                    .collect::<Vec<_>>()
            },
        );
        rows.append(&mut tail);
        rows.sort_unstable_by_key(|row| row.0);
        rows.into_iter().map(|(_, item)| item).collect()
    } else {
        requests
            .par_iter()
            .map(|q| {
                if q["version"] == 1 && q["op"] == "spotRequirement" {
                    process((compile(q), q))
                } else {
                    workers.observe();
                    (super::super::execute(q), SpotCounts::default())
                }
            })
            .collect()
    };
    let observed = workers
        .0
        .iter()
        .filter(|f| f.load(Ordering::Relaxed))
        .count();
    let mut counts = SpotCounts {
        workers: observed,
        reference_fields,
        ..Default::default()
    };
    let rows = outputs
        .into_iter()
        .map(|(v, used)| {
            counts.aimed += used.aimed;
            counts.traced += used.traced;
            counts.differentiated += used.differentiated;
            v
        })
        .collect();
    (rows, counts)
}
