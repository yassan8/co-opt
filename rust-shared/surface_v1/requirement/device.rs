//! FP64 predictors for the same stop equations used by a spot requirement.
//! The device supplies *only* launch estimates. Ray validity, the final
//! Newton correction, the physical trace and the AD tape stay on the host.
use super::*;
use crate::optimizer_spot::AimBatch;
use crate::surface_v1::{aim::Prefix, forward::values};
use rayon::prelude::*;

type Job = Result<(Book, Spot)>;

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
    let outputs: Vec<_> = if eligible {
        jobs.into_par_iter()
            .zip(requests)
            .map(|(compiled, q)| {
                let mut used = 0;
                let result = compiled.and_then(|(book, spot)| {
                    let out = spot.evaluate(&book, q)?;
                    used = spot.accepted.get();
                    Ok(out)
                });
                (
                    rayon::current_thread_index(),
                    super::super::response(result),
                    used,
                )
            })
            .collect()
    } else {
        requests
            .par_iter()
            .map(|q| (rayon::current_thread_index(), super::super::execute(q), 0))
            .collect()
    };
    let observed = outputs
        .iter()
        .filter_map(|(id, _, _)| *id)
        .collect::<std::collections::BTreeSet<_>>()
        .len();
    let used = outputs.iter().map(|(_, _, n)| *n).sum();
    (
        outputs.into_iter().map(|(_, a, _)| a).collect(),
        observed,
        used,
    )
}
