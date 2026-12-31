//! Full Desktop maps consume the same checked rays as the scalar RMS API.
//! Keep the original grid order and every diagnostic (including first/stop
//! checkpoints). Hold only a strip of the pupil, never a second complete map.
use super::{device, Device, Job, PackedMeta, Ray, Workers};
use crate::{trace_single_ray_hit_point_with_meta_core_impl as trace, OpdTraceCheckpoints};
use rayon::prelude::*;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

pub fn map(request: &Value, device: Device) -> Result<Value, String> {
    super::validate(request)?;
    let workers = Workers::default();
    let job = Job {
        workers: &workers,
        mode:Default::default(),
        field:0,
        device,
        gpu: Default::default(),
        seen: AtomicU64::new(0),
    };
    let result = crate::run_opd_internal(request, None, None, None, None, Some(&job));
    let mut response = match job.gpu.get() {
        Some(Err(reason)) => {
            // Discard the entire field if any strip failed verification.
            let mut cpu = map(request, Device::Cpu)?;
            cpu["fallback"] = json!(reason);
            cpu
        }
        Some(Ok((count, retries))) if *count > 0 => {
            let mut data = result?;
            data["accelerator"] = json!(device.accelerator());
            data["cudaRays"] = json!(count);
            data["cpuRetriedRays"] = json!(retries);
            data["rayonWorkersObserved"] = json!(job.seen.load(Relaxed).count_ones());
            data
        }
        _ => {
            let mut data = result?;
            data["rayonWorkersObserved"] = json!(job.seen.load(Relaxed).count_ones());
            data
        }
    };
    response["backend"] = json!("native-rust-opd-map");
    Ok(response)
}

type Record = (usize, Ray, [f64; 5], OpdTraceCheckpoints);

pub(crate) struct MapStrip<'a> {
    job: &'a Job<'a>,
    lines: std::vec::IntoIter<Vec<Record>>,
    hits: usize,
    retries: usize,
}
impl<'a> MapStrip<'a> {
    pub(crate) fn new(job: &'a Job<'a>) -> Self {
        Self {
            job,
            lines: Vec::new().into_iter(),
            hits: 0,
            retries: 0,
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn row(
        &mut self,
        y: usize,
        n: usize,
        cells: bool,
        p: &PackedMeta,
        target: usize,
        first: Option<usize>,
        stop: usize,
        object_n: f64,
        launch: impl Fn(f64, f64) -> Option<Ray> + Sync,
    ) -> Result<Vec<Record>, String> {
        if let Some(line) = self.lines.next() {
            return Ok(line);
        }
        let end = (y + (65536 / n).max(1)).min(n);
        let run = |ray: &Ray, last: usize, checks: &mut OpdTraceCheckpoints| {
            trace(
                ray,
                last,
                object_n,
                &p.row_meta,
                &p.row_params,
                &p.row_origins,
                &p.row_inv_rots,
                &p.row_rots,
                p.row_count,
                Some(checks),
            )
        };
        // The CPU reference and the whole-field retry use the same bounded
        // strips as the device. Keep each full trace and its diagnostic
        // checkpoints together, then reduce in the original grid order.
        let coord = |i| super::coordinate(i, n, cells);
        if matches!(self.job.device, Device::Cpu) {
            self.lines = (y..end)
                .into_par_iter()
                .map(|j| {
                    self.job.work(|| {
                        let v = coord(j);
                        (0..n)
                            .filter_map(|x| {
                                let u = coord(x);
                                if u * u + v * v > 1. + 1e-9 {
                                    return None;
                                }
                                let ray = launch(u, v)?;
                                let mut c = OpdTraceCheckpoints::new(
                                    first,
                                    Some(stop),
                                    target.checked_sub(1),
                                );
                                let hit = run(&ray, target, &mut c);
                                Some((x, ray, hit, c))
                            })
                            .collect::<Vec<_>>()
                    })
                })
                .collect::<Vec<_>>()
                .into_iter();
            return self
                .lines
                .next()
                .ok_or_else(|| "Missing CPU pupil row".to_owned());
        }
        let check = |ray: &Ray| {
            let mut c = OpdTraceCheckpoints::new(None, None, target.checked_sub(1));
            (run(ray, target, &mut c), c.previous_state)
        };
        let finish = |x: usize, _y: usize, ray: Ray, (hit, previous): super::Hit| {
            let mut c = OpdTraceCheckpoints::new(first, Some(stop), None);
            if hit[0] == 1. {
                // The target intersection precedes refraction. Go one face
                // past the stop to record its outgoing ray, including OPL.
                let last = stop.max(first.unwrap_or(0)).saturating_add(1).min(target);
                let _ = run(&ray, last, &mut c);
                if stop < target && c.stop_state.is_none()
                    || first.is_some_and(|i| i < target) && c.first_state.is_none()
                {
                    return Err("missing pupil checkpoint".to_owned());
                }
                c.previous_state = previous;
            }
            Ok(Some((x, ray, hit, c)))
        };
        let field = device::evaluate(
            self.job,
            n,
            y..end,
            p,
            target,
            object_n,
            coord,
            &launch,
            &check,
            &finish,
        )
        .map_err(|reason| {
            let _ = self.job.gpu.set(Err(reason));
            reason.to_owned()
        })?;
        self.hits += field.gpu_rays;
        self.retries += field.retries;
        if end == n {
            let _ = self.job.gpu.set(Ok((self.hits, self.retries)));
        }
        self.lines = field.rows.into_iter();
        self.lines
            .next()
            .ok_or_else(|| "Missing pupil row".to_owned())
    }
}
