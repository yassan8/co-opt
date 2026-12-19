//! FP64 predictors for the same stop equations used by a spot requirement.
//! The device supplies *only* launch estimates. Ray validity, the final
//! Newton correction, the physical trace and the AD tape stay on the host.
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
/// worker count and only those device estimates verified by the solver.
pub fn spot_batch(requests: &[Value], device: Option<AimBatch>) -> (Vec<Value>, usize, usize) {
    let size = requests
        .iter()
        .map(|q| q["rayCount"].as_u64().unwrap_or(0).min(1_048_577))
        .sum::<u64>();
    let eligible = device.is_some()
        && (4096..=524288).contains(&size)
        && requests.len() <= 24
        && requests.iter().all(|q| {
            q["version"] == 1
                && q["op"] == "spotRequirement"
                && q["gradient"]["mode"] != "finiteDifferenceCheck"
        });
    let mut jobs = Vec::new();
    if eligible {
        jobs = requests.iter().map(compile).collect();
        predict(&mut jobs, device.unwrap());
    }
    let workers = Arc::new(Workers(
        (0..rayon::current_num_threads())
            .map(|_| AtomicBool::new(false))
            .collect(),
    ));
    let process = |(job, q): (Job, &Value)| {
        workers.observe();
        let mut used = 0;
        let result = job.and_then(|(book, mut spot)| {
            spot.workers = Some(Arc::clone(&workers));
            let out = spot.evaluate(&book, q)?;
            used = spot.accepted.get();
            Ok(out)
        });
        (super::super::response(result), used)
    };
    let outputs: Vec<_> = if eligible {
        jobs.into_par_iter().zip(requests).map(process).collect()
    } else {
        requests
            .par_iter()
            .map(|q| {
                if q["version"] == 1 && q["op"] == "spotRequirement" {
                    process((compile(q), q))
                } else {
                    workers.observe();
                    (super::super::execute(q), 0)
                }
            })
            .collect()
    };
    let observed = workers
        .0
        .iter()
        .filter(|f| f.load(Ordering::Relaxed))
        .count();
    let used = outputs.iter().map(|(_, n)| *n).sum();
    (
        outputs.into_iter().map(|(v, _)| v).collect(),
        observed,
        used,
    )
}
