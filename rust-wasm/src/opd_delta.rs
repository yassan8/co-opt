//! Finite differences only. A reference field belongs to one accepted point
//! of one solve. No optical inputs or results are cached between solves.
use super::{device, reduce, Hit, Job, PackedMeta, Ray, Reduction, Sample};
use rayon::prelude::*;
use std::sync::{
    atomic::{AtomicUsize, Ordering::Relaxed},
    OnceLock,
};

pub type Trace = fn(Vec<f32>, Vec<f32>) -> Result<(Vec<f32>, usize), String>;
pub struct Field {
    train: Vec<f64>,
    rows: Vec<Vec<Option<(Ray, Hit)>>>,
}
pub type Anchor = OnceLock<Field>;
#[derive(Clone, Copy, Default)]
pub enum Mode<'a> {
    #[default]
    Full,
    Save(&'a [Anchor]),
    Probe(&'a [Anchor], Trace, &'a Stats),
}
#[derive(Default)]
pub struct Stats {
    pub rays: AtomicUsize,
    pub fields: AtomicUsize,
    pub failed: AtomicUsize,
    pub max_group: AtomicUsize,
    pub retraced: AtomicUsize,
}

fn surfaces(base: &[f64], current: &[f64]) -> Option<Vec<f32>> {
    if base.len() != current.len() {
        return None;
    }
    let mut data = vec![(base.len() / 5) as f32];
    for (a, b) in base.chunks_exact(5).zip(current.chunks_exact(5)) {
        if a[3..] != b[3..] || (a[1] == 0.) != (b[1] == 0.) || a[3] <= 0. || a[4] <= 0. {
            return None;
        }
        let c = if a[1] == 0. { 0. } else { 1. / a[1] };
        let dc = if b[1] == 0. { 0. } else { 1. / b[1] - c };
        if (b[0] - a[0]).abs() > 0.002 || dc.abs() > 1e-5 {
            return None;
        }
        data.extend([a[0], c, b[2], a[3], a[3] / a[4], b[0] - a[0], dc].map(|v| v as f32));
    }
    Some(data)
}

fn apply(base: Hit, delta: &[f32]) -> Option<Hit> {
    let (mut hit, Some(mut state)) = base else {
        return None;
    };
    if delta[0] != 1. || hit[0] != 1. || !delta.iter().all(|v| v.is_finite()) {
        return None;
    }
    for j in 1..5 {
        hit[j] += delta[j] as f64
    }
    for j in 1..8 {
        state[j] += delta[j + 4] as f64
    }
    Some((hit, Some(state)))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn evaluate(
    base: &Field,
    send: Trace,
    stats: &Stats,
    n: usize,
    tilt: bool,
    piston: bool,
    packed: &PackedMeta,
    target: usize,
    object_n: f64,
    coordinate: impl Fn(usize) -> f64,
    launch: &impl Fn(f64, f64) -> Option<Ray>,
    trace: &impl Fn(&Ray) -> Hit,
    finish: &impl Fn(usize, usize, Ray, Hit) -> Result<Option<Sample>, String>,
) -> Option<Reduction> {
    let train = device::train(packed, target, object_n)?;
    let table = surfaces(&base.train, &train)?;
    if n != base.rows.len() || n > 512 {
        return None;
    }
    let mut rays = Vec::with_capacity(n * n);
    let mut input = Vec::with_capacity(n * n * 13);
    let mut requested = 0;
    for y in 0..n {
        let v = coordinate(y);
        for x in 0..n {
            let u = coordinate(x);
            if u * u + v * v > 1. + 1e-9 {
                continue;
            }
            requested += 1;
            let Some(ray) = launch(u, v) else { continue };
            let idx = base.rows[y][x].and_then(|(a, hit)| {
                if hit.0[0] != 1.
                    || (3..6).any(|k| ray[k] != a[k])
                    || (0..3).any(|k| (ray[k] - a[k]).abs() > 0.002)
                {
                    return None;
                }
                let offset = input.len() / 13;
                input.push(0.);
                input.extend(a.map(|v| v as f32));
                input.extend((0..6).map(|j| (ray[j] - a[j]) as f32));
                Some(offset)
            });
            rays.push((x, y, ray, idx));
        }
    }
    let count = input.len() / 13;
    if count < 64 || count * 2 < rays.len() {
        return None;
    }
    let (output, group) = send(table, input).ok()?;
    if output.len() != count * 12 {
        return None;
    }
    let mut rows: Vec<_> = (0..n).map(|_| Vec::with_capacity(n)).collect();
    let mut used = 0;
    let stride = (count / 32).max(1);
    let total = rays.len();
    for (x, y, ray, idx) in rays {
        let estimate = idx.and_then(|k| apply(base.rows[y][x]?.1, &output[12 * k..12 * k + 12]));
        let sample = if let Some(hit) = estimate {
            let value = finish(x, y, ray, hit).ok()??;
            let k = idx?;
            if k % stride == 0 || k + 1 == count {
                // Audit in waves, after projection onto the actual reference
                // sphere. A single mismatch invalidates this entire field.
                let exact = finish(x, y, ray, trace(&ray)).ok()??;
                if (value.waves - exact.waves).abs() > 2e-9 {
                    return None;
                }
                Some(exact)
            } else {
                used += 1;
                Some(value)
            }
        } else {
            finish(x, y, ray, trace(&ray)).ok()?
        };
        if let Some(s) = sample {
            rows[y].push(s)
        }
    }
    if used == 0 {
        return None;
    }
    let result = reduce(rows, requested, tilt, piston).ok()?;
    stats.rays.fetch_add(used, Relaxed);
    stats.fields.fetch_add(1, Relaxed);
    stats.retraced.fetch_add(total - used, Relaxed);
    stats.max_group.fetch_max(group, Relaxed);
    Some(result)
}

// Preserve the exact CPU trace, including failed launches, for later deltas.
#[allow(clippy::too_many_arguments)]
pub(super) fn capture(
    job: &Job,
    slot: &Anchor,
    train: Vec<f64>,
    n: usize,
    tilt: bool,
    piston: bool,
    coordinate: impl Fn(usize) -> f64 + Sync,
    launch: &(impl Fn(f64, f64) -> Option<Ray> + Sync),
    trace: &(impl Fn(&Ray) -> Hit + Sync),
    finish: &(impl Fn(usize, usize, Ray, Hit) -> Result<Option<Sample>, String> + Sync),
) -> Result<Reduction, String> {
    let symmetric =
        std::env::var_os("COOPT_OPD_MIRROR_X").as_deref() != Some(std::ffi::OsStr::new("0"));
    let parts = (0..n)
        .into_par_iter()
        .map(|y| {
            job.work(|| {
                let mut pairs = symmetric.then(|| super::mirror::Pairs::new(n));
                let mut cache = vec![None; n];
                let mut row = Vec::with_capacity(n);
                let mut requested = 0;
                let v = coordinate(y);
                for x in 0..n {
                    let u = coordinate(x);
                    if u * u + v * v > 1. + 1e-9 {
                        continue;
                    }
                    requested += 1;
                    let Some(ray) = launch(u, v) else { continue };
                    let hit = match &mut pairs {
                        Some(c) => c.trace(x, ray, trace),
                        None => trace(&ray),
                    };
                    cache[x] = Some((ray, hit));
                    if let Some(sample) = finish(x, y, ray, hit)? {
                        row.push(sample)
                    }
                }
                Ok::<_, String>((cache, row, requested))
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let mut rows = Vec::with_capacity(n);
    let mut samples = Vec::with_capacity(n);
    let mut requested = 0;
    for (cache, row, k) in parts {
        rows.push(cache);
        samples.push(row);
        requested += k
    }
    let _ = slot.set(Field { train, rows });
    reduce(samples, requested, tilt, piston)
}
