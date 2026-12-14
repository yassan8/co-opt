//! Deterministic parallelism for independent rows, rays and detector samples.
//! Reductions within one sample keep the serial operation order.
#[cfg(feature = "native-rayon")]
use rayon::prelude::*;

#[cfg(feature = "native-rayon")]
thread_local! {
    static OBSERVED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static SERIAL: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(feature = "native-rayon")]
pub(crate) fn take_workers() -> usize {
    OBSERVED.with(|n| n.replace(0))
}

#[cfg(feature = "native-rayon")]
pub(crate) fn observe(workers: usize) {
    OBSERVED.with(|n| n.set(n.get().max(workers)));
}

/// Reference run for numerical regression tests and benchmark harnesses.
/// The setting is local to the submitting thread and restored on unwind.
#[cfg(feature = "native-rayon")]
pub fn serial<R>(run: impl FnOnce() -> R) -> R {
    struct Restore(bool);
    impl Drop for Restore {
        fn drop(&mut self) {
            SERIAL.with(|s| s.set(self.0));
        }
    }
    let _reset = Restore(SERIAL.with(|s| s.replace(true)));
    run()
}

pub(crate) fn records<T: Send>(
    data: &mut [T],
    stride: usize,
    _threshold: usize,
    apply: impl Fn(usize, &mut [T]) + Sync + Send,
) {
    debug_assert!(stride > 0 && data.len() % stride == 0);
    #[cfg(feature = "native-rayon")]
    if data.len() / stride >= _threshold
        && !SERIAL.with(|s| s.get())
        && rayon::current_num_threads() > 1
    {
        let workers = crate::ObservedWorkers::default();
        let block = (data.len() / stride / (rayon::current_num_threads() * 4)).max(1);
        data.par_chunks_mut(stride * block)
            .enumerate()
            .for_each(|(k, items)| {
                workers.mark();
                for (i, dst) in items.chunks_exact_mut(stride).enumerate() {
                    apply(k * block + i, dst);
                }
            });
        observe(workers.count());
        return;
    }
    for (i, item) in data.chunks_exact_mut(stride).enumerate() {
        apply(i, item);
    }
}

#[cfg(all(test, feature = "native-rayon"))]
mod tests {
    use super::*;
    use crate::image_analysis::{warp_detector, DetectorConvolution};
    use std::time::Instant;

    fn rays(count: usize) -> Vec<f64> {
        let launch: Vec<_> = (0..count)
            .flat_map(|i| {
                [
                    ((i % 128) as f64 - 63.5) / 12.,
                    ((i / 128 % 128) as f64 - 63.5) / 12.,
                    -5.,
                    0.,
                    0.,
                    1.,
                ]
            })
            .collect();
        let rows = serde_json::json!([
          {"object type":"Object","thickness":"INF"},
          {"object type":"Stop","radius":50,"semidia":10,"thickness":5,"material":"N-BK7","__cooptResolvedRindex":1.5168},
          {"radius":-50,"thickness":47.5,"semidia":10,"material":"AIR"},
          {"object type":"Image","radius":"INF","semidia":20}
        ]);
        let result = crate::trace_ray_batch_hit_point_with_rows_json(
            rows.to_string(),
            &launch,
            count,
            3,
            0.5875618,
            1.,
        )
        .unwrap();
        assert!(result
            .chunks_exact(6)
            .all(|r| r[0] == 1. && r.iter().all(|x| x.is_finite())));
        result
    }

    #[test]
    fn ray_order_and_evidence() {
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(3)
            .build()
            .unwrap();
        pool.install(|| {
            take_workers();
            let reference = serial(|| rays(513));
            assert_eq!(take_workers(), 0);
            assert_eq!(reference, rays(513));
            assert!((1..=3).contains(&take_workers()));
            let _ = rays(8);
            assert_eq!(take_workers(), 0);
        });
    }

    fn measure<T: PartialEq>(name: &str, compute: impl Fn() -> T) {
        let reference = serial(&compute);
        let candidate = compute();
        assert!(reference == candidate, "{name} warmup mismatch");
        let mut times = [vec![], vec![]];
        let mut peak = 0;
        for i in 0..9 {
            for j in [i % 2, 1 - i % 2] {
                take_workers();
                let start = Instant::now();
                let result = if j == 0 { serial(&compute) } else { compute() };
                times[j].push(start.elapsed().as_secs_f64() * 1000.);
                let workers = take_workers();
                if j == 0 {
                    assert_eq!(workers, 0);
                } else {
                    peak = peak.max(workers);
                }
                assert!(reference == result, "{name} output differs");
            }
        }
        for t in &mut times {
            t.sort_by(f64::total_cmp)
        }
        let (a, b) = (times[0][4], times[1][4]);
        println!("BENCH {name} serial_ms={a:.4} rayon_ms={b:.4} speedup={:.3} workers={peak} max_delta=0",a/b);
    }

    #[test]
    #[ignore = "run with --release --features native-rayon -- --ignored --nocapture --test-threads=1"]
    fn benchmark_native_physics() {
        measure("trace_65536", || rays(65536));
        let n = 512;
        let real: Vec<Vec<_>> = (0..n)
            .map(|y| (0..n).map(|x| ((x + 3 * y) as f64 / 17.).sin()).collect())
            .collect();
        let imag = vec![vec![0.; n]; n];
        measure("fft_512", || {
            crate::fft2d_forward_internal(&real, &imag).unwrap()
        });
        let pix: Vec<_> = (0..n * n * 4)
            .map(|i| {
                if i % 4 == 3 {
                    255
                } else {
                    (i * 79 % 251) as u8
                }
            })
            .collect();
        measure("warp_512", || {
            warp_detector(
                n,
                n,
                &pix,
                2,
                &[-0.02, 0.02, -0.02, 0.02],
                &[0.01, 0.01, -0.01, -0.01],
                &[-1., 1., 2., 2., -1., 1., 2., 2.],
            )
        });
        let mut psf = vec![0.];
        for y in -5..=5 {
            for x in -5..=5 {
                psf.extend([x as f64, y as f64, 1. / 121.]);
            }
        }
        measure("blur_512_121", || {
            let mut d = DetectorConvolution::new(n, n, &pix).unwrap();
            d.tile(0, 0, n, n, &psf, &[], &[]).unwrap();
            d.finish()
        });
    }
}
