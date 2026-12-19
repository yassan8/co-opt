//! Replays saved packed optical requests. Generate a local input file with
//! diagnostics/optimizer/aim-batches.mjs. Native single worker, Rayon and
//! CubeCL use identical pupil frames, wavelengths, keys and FP64 values.
use serde::Deserialize;
use std::time::Instant;
use surface_origins::optimizer_spot::{SpotEngine, trace_fields};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Batch {
    name: String,
    grid: bool,
    count: usize,
    rings: usize,
    stop: usize,
    stop_only: bool,
    wavelength: f64,
    fields: Vec<f64>,
    meta: Vec<i32>,
    params: Vec<Option<f64>>,
    positions: Vec<f64>,
    inv: Vec<f64>,
    rotations: Vec<f64>,
    keys: Vec<i32>,
    expected: Vec<f64>,
}

fn main() {
    let path = std::env::args_os()
        .nth(1)
        .expect("Path to packed reference batches");
    let batches: Vec<Batch> =
        serde_json::from_reader(std::io::BufReader::new(std::fs::File::open(path).unwrap()))
            .expect("valid packed batches");
    assert!(!batches.is_empty());
    let mut modes = vec!["serial", "rayon"];
    #[cfg(feature = "cubecl-cuda")]
    modes.push("cubecl");
    let started = Instant::now();
    let mut max_rms = 0_f64;
    let mut max_deriv = 0_f64;
    let mut gpu_rays = 0;
    println!(
        "index,case,grid,rays,keys,um,mode,workers,acceptedGpuRays,maxRmsUm,maxDiameterUm,maxGradient,maxRelativeGradient,firstMs,medianMs"
    );
    for (i, b) in batches.iter().enumerate() {
        assert!(
            (1..=131072).contains(&b.count)
                && b.fields.len() % 25 == 0
                && b.fields.len() / 25 <= 256
        );
        let parameters: Vec<_> = b
            .params
            .iter()
            .enumerate()
            .map(|(j, v)| match v {
                Some(x) => *x,
                None if matches!(j % 24, 0 | 12 | 17) => f64::INFINITY,
                None => f64::NAN,
            })
            .collect();
        let stride = if b.keys.is_empty() {
            3
        } else {
            7 + 4 * b.keys.len()
        };
        let mut serial = None;
        for &mode in &modes {
            let mut engine = SpotEngine {
                parallel: mode != "serial",
                ..Default::default()
            };
            #[cfg(feature = "cubecl-cuda")]
            if mode == "cubecl" {
                engine.aim = Some(co_opt_gpu::aim_pupil);
            }
            let mut times = Vec::new();
            let mut first = 0.;
            let mut worst = [0_f64; 4];
            let mut workers = 0;
            let mut used = 0;
            for rep in 0..4 {
                let t = Instant::now();
                let values = trace_fields(
                    b.grid,
                    &b.fields,
                    b.count,
                    b.rings,
                    b.stop,
                    b.stop_only,
                    b.wavelength,
                    &b.meta,
                    &parameters,
                    &b.positions,
                    &b.inv,
                    &b.rotations,
                    &b.keys,
                    false,
                    &mut engine,
                );
                let duration = t.elapsed().as_secs_f64() * 1000.;
                if rep == 0 {
                    first = duration;
                } else {
                    times.push(duration);
                }
                assert!(
                    started.elapsed().as_secs() < 299,
                    "kernel validation exceeded time limit, see previous records"
                );
                assert_eq!(
                    values.len(),
                    b.expected.len(),
                    "case {i}, {mode}: incompatible output"
                );
                if mode != "cubecl" {
                    if let Some(ref cpu) = serial {
                        assert_eq!(&values, cpu, "CPU order changed");
                    } else {
                        serial = Some(values.clone());
                    }
                }
                for (j, (&v, &r)) in values.iter().zip(&b.expected).enumerate() {
                    let err = (v - r).abs();
                    assert!(err.is_finite());
                    match j % stride {
                        0 => {
                            assert_eq!(v, r, "case {i}, {mode}, field {}: transmitted", j / stride)
                        }
                        1 => worst[0] = worst[0].max(err),
                        2 => worst[1] = worst[1].max(err),
                        k if k == stride - 1 => {
                            assert_eq!(v, r, "case {i}, {mode}: off-target count")
                        }
                        _ => {
                            worst[2] = worst[2].max(err);
                            worst[3] = worst[3].max(err / r.abs().max(1.));
                        }
                    }
                }
                workers = workers.max(engine.workers);
                used = used.max(engine.accepted_gpu_rays);
            }
            times.sort_by(f64::total_cmp);
            assert!(
                worst[0] < 1e-6 && worst[1] < 1e-5 && worst[3] < 1e-6,
                "{i} {mode}: {worst:?}"
            );
            max_rms = max_rms.max(worst[0]);
            max_deriv = max_deriv.max(worst[2]);
            gpu_rays += used;
            println!(
                "{i},{},{},{},{},{},{mode},{workers},{used},{:e},{:e},{:e},{:e},{first:.5},{:.5}",
                b.name.replace(',', "_"),
                b.grid,
                b.count,
                b.keys.len(),
                b.wavelength,
                worst[0],
                worst[1],
                worst[2],
                worst[3],
                times[1]
            );
        }
    }
    #[cfg(feature = "cubecl-cuda")]
    assert!(
        gpu_rays > 0,
        "GPU execution was requested but no launch passed validation"
    );
    eprintln!(
        "{} cases. max RMS {max_rms:e} um, derivative {max_deriv:e}, {gpu_rays} validated GPU launches",
        batches.len()
    );
}
