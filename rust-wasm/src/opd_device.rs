//! Admission and verification for FP64 sequential ray bundles. The CPU
//! retains the full launch, reference, aperture-edge and fit semantics.
use super::{Hit, Job, PackedMeta, Ray, Sample};
use rayon::prelude::*;

pub type Trace = fn(Vec<f64>, Vec<f64>) -> Result<Vec<f64>, String>;

#[derive(Clone, Copy, Default)]
pub enum Device {
    #[default]
    Cpu,
    Unavailable,
    Cuda(Trace),
}

pub(super) struct Completed {
    pub rows: Vec<Vec<Sample>>,
    pub requested: usize,
    pub gpu_rays: usize,
    pub retries: usize,
}

// The wavefront kernel accepts only a coaxial chain of spheres and planes.
// Reject all packed extensions or coordinate systems it cannot reproduce.
fn train(p: &PackedMeta, target: usize, mut index: f64) -> Option<Vec<f64>> {
    let mut out = Vec::new();
    if target >= p.row_count || target > 128 || !(index > 0.) {
        return None;
    }
    let identity = [1., 0., 0., 0., 1., 0., 0., 0., 1.];
    for i in 0..=target {
        let kind = p.row_meta[4 * i];
        if i == 0 && kind == 1 {
            continue;
        }
        let flags = p.row_meta[4 * i + 1];
        let start = i * 24;
        let params = &p.row_params[start..start + 24];
        if kind != 0
            || flags & !(2 | 8) != 0
            || p.row_rots[9 * i..9 * i + 9] != identity
            || p.row_inv_rots[9 * i..9 * i + 9] != identity
            || p.row_origins[3 * i] != 0.
            || p.row_origins[3 * i + 1] != 0.
            || params[1..12].iter().any(|v| *v != 0.)
            || !crate::asphere_polynomial::unpack(&p.row_params, start).is_empty()
            || params[16] < 0.
        {
            return None;
        }
        let next = if params[20] > 0. && (index - params[20]).abs() > super::super::EPS_R {
            params[20]
        } else {
            index
        };
        let radius = if flags & 2 != 0 {
            0.
        } else if params[0].is_finite() && params[0].abs() > 1e-10 {
            params[0]
        } else {
            return None;
        };
        let aperture = if params[17].is_finite() {
            params[17]
        } else {
            0.
        };
        out.extend([p.row_origins[3 * i + 2], radius, aperture, index, next]);
        index = next;
    }
    (out.len() >= 10 && out.iter().all(|x| x.is_finite())).then_some(out)
}

fn recover(output: &[f64]) -> Option<Hit> {
    if !output.iter().all(|v| v.is_finite()) {
        return None;
    }
    match output[0] {
        0. => Some(([4., 0., 0., 0., 0.], None)),
        1. => Some((
            [1., output[1], output[2], output[3], output[4]],
            Some([
                1., output[5], output[6], output[7], output[8], output[9], output[10], output[11],
            ]),
        )),
        _ => None,
    }
}

fn agrees(cpu: Hit, device: Hit) -> bool {
    if cpu.0[0] != device.0[0] {
        return false;
    }
    if cpu.0[0] != 1. {
        return true;
    }
    let close = |cpu: &[f64], gpu: &[f64]| {
        cpu.iter().zip(gpu).enumerate().all(|(i, (a, b))| {
            (a - b).abs()
                <= match i {
                    1 => 2e-9,
                    5.. => 1e-12,
                    _ => 1e-10,
                }
        })
    };
    match (cpu.1, device.1) {
        (Some(c), Some(d)) => close(&cpu.0, &device.0) && close(&c, &d),
        _ => false,
    }
}

// Bound pinned/device memory and the number of outstanding host buffers
// without restricting the input pupil grid. Re-evaluate the entire field
// when a check fails. No partial reductions are returned on a retry.
#[allow(clippy::too_many_arguments)]
pub(super) fn evaluate(
    job: &Job,
    n: usize,
    p: &PackedMeta,
    target: usize,
    object_n: f64,
    coordinate: impl Fn(usize) -> f64 + Sync,
    launch: &(impl Fn(f64, f64) -> Option<Ray> + Sync),
    trace: &(impl Fn(&Ray) -> Hit + Sync),
    finish: &(impl Fn(usize, usize, Ray, Hit) -> Result<Option<Sample>, String> + Sync),
) -> Result<Completed, &'static str> {
    let Device::Cuda(send) = job.device else {
        return Err("cuda-not-compiled");
    };
    let train = train(p, target, object_n).ok_or("unsupported-prescription")?;
    let mut output = Completed {
        rows: Vec::with_capacity(n),
        requested: 0,
        gpu_rays: 0,
        retries: 0,
    };
    let step = 131072 / n;
    for y0 in (0..n).step_by(step) {
        let end = (y0 + step).min(n);
        let prepared = (y0..end)
            .into_par_iter()
            .map(|y| {
                job.work(|| {
                    let v = coordinate(y);
                    let mut rays = Vec::with_capacity(n);
                    let mut requested = 0;
                    for x in 0..n {
                        let u = coordinate(x);
                        if u * u + v * v > 1. + 1e-9 {
                            continue;
                        }
                        requested += 1;
                        if let Some(ray) = launch(u, v) {
                            rays.push((x, ray));
                        }
                    }
                    (requested, rays)
                })
            })
            .collect::<Vec<_>>();
        let mut input = Vec::with_capacity((end - y0) * n * 6);
        let mut offsets = Vec::with_capacity(end - y0);
        for (requested, row) in &prepared {
            output.requested += *requested;
            offsets.push(input.len() / 6);
            for (_, ray) in row {
                input.extend_from_slice(ray);
            }
        }
        if input.is_empty() {
            continue;
        }
        let count = input.len() / 6;
        let out = send(train.clone(), input).map_err(|_| "cuda-unavailable-or-failed")?;
        if out.len() != count * 12 {
            return Err("cuda-response-size");
        }
        let stride = (count / 16).max(1);
        let completed = prepared
            .into_par_iter()
            .enumerate()
            .map(|(j, (_, rays))| {
                job.work(|| {
                    let mut valid = Vec::with_capacity(rays.len());
                    let mut gpu_rays = 0;
                    let mut retries = 0;
                    for (k, (x, ray)) in rays.into_iter().enumerate() {
                        let idx = offsets[j] + k;
                        let state = if let Some(hit) = recover(&out[idx * 12..idx * 12 + 12]) {
                            if (idx % stride == 0 || idx + 1 == count) && !agrees(trace(&ray), hit)
                            {
                                return Err("cuda-cpu-check-failed");
                            }
                            gpu_rays += 1;
                            hit
                        } else {
                            retries += 1;
                            trace(&ray)
                        };
                        if let Some(sample) =
                            finish(x, y0 + j, ray, state).map_err(|_| "cuda-projection-check")?
                        {
                            valid.push(sample);
                        }
                    }
                    Ok((valid, gpu_rays, retries))
                })
            })
            .collect::<Vec<_>>();
        for result in completed {
            let (row, gpu_rays, retries) = result?;
            output.rows.push(row);
            output.gpu_rays += gpu_rays;
            output.retries += retries;
        }
    }
    if output.gpu_rays == 0 {
        return Err("cuda-no-usable-rays");
    }
    Ok(output)
}
