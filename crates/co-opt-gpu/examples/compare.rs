//! cargo run --release --example compare --features cuda,cubecl-cuda
use co_opt_gpu::{Engine, forward};

fn reference(input: &[f64], n: usize) -> Vec<f64> {
    use rustfft::{FftPlanner, num_complex::Complex};
    let fft = FftPlanner::<f64>::new().plan_fft_forward(n);
    let mut v: Vec<_> = input
        .chunks_exact(2)
        .map(|c| Complex::new(c[0], c[1]))
        .collect();
    let mut t = vec![Complex::default(); n * n];
    for _ in 0..2 {
        for line in v.chunks_exact_mut(n) {
            fft.process(line);
        }
        for y in 0..n {
            for x in 0..n {
                t[x * n + y] = v[y * n + x];
            }
        }
        std::mem::swap(&mut t, &mut v);
    }
    v.into_iter().flat_map(|c| [c.re, c.im]).collect()
}
fn pupil(n: usize) -> Vec<f64> {
    (0..n * n)
        .flat_map(|i| {
            let x = (i % n) as f64 * 2. / n as f64 - 1.;
            let y = (i / n) as f64 * 2. / n as f64 - 1.;
            let r2 = x * x + y * y;
            if r2 > 0.64 {
                [0., 0.]
            } else {
                let (s, c) =
                    (std::f64::consts::TAU * (0.22 * r2 * r2 + 0.14 * y * r2 - 0.05 * x)).sin_cos();
                [c, s]
            }
        })
        .collect()
}
fn compare(a: &[f64], b: &[f64]) -> (f64, f64) {
    let mut peak = 0f64;
    let mut err = 0f64;
    let mut intensity = 0f64;
    for (x, y) in a.chunks_exact(2).zip(b.chunks_exact(2)) {
        assert!(y[0].is_finite() && y[1].is_finite());
        let ix = x[0] * x[0] + x[1] * x[1];
        let iy = y[0] * y[0] + y[1] * y[1];
        peak = peak.max(ix);
        err = err.max((x[0] - y[0]).hypot(x[1] - y[1]));
        intensity = intensity.max((ix - iy).abs());
    }
    (err / peak.sqrt(), intensity / peak)
}
fn main() {
    let backends = [
        ("CPU", None, true),
        ("Rayon", None, false),
        #[cfg(feature = "cubecl-cuda")]
        ("CubeCL", Some(Engine::CubeCl), false),
        #[cfg(feature = "cuda")]
        ("cuFFT", Some(Engine::CuFft), false),
    ];
    for n in [128usize, 256, 512, 1024, 2048] {
        let field = pupil(n);
        let oracle = reference(&field, n);
        let real: Vec<Vec<f64>> = field
            .chunks_exact(2 * n)
            .map(|r| r.iter().step_by(2).copied().collect())
            .collect();
        let imag: Vec<Vec<f64>> = field
            .chunks_exact(2 * n)
            .map(|r| r.iter().skip(1).step_by(2).copied().collect())
            .collect();
        let cpu = || surface_origins::fft2d_forward_internal(&real, &imag).unwrap();
        let mut times = vec![vec![]; backends.len()];
        let mut worst = vec![(0f64, 0f64); backends.len()];
        for k in 0..10 {
            for j in 0..backends.len() {
                let idx = (j + k) % backends.len();
                let (name, engine, serial) = backends[idx];
                let start = std::time::Instant::now();
                let (re, im) = if let Some(engine) = engine {
                    let mut input = Vec::with_capacity(2 * n * n);
                    for (r, i) in real.iter().zip(&imag) {
                        for (&x, &y) in r.iter().zip(i) {
                            input.extend([x, y]);
                        }
                    }
                    let result = forward(engine, input, n).unwrap();
                    let r = result
                        .chunks_exact(2 * n)
                        .map(|r| r.iter().step_by(2).copied().collect())
                        .collect();
                    let i = result
                        .chunks_exact(2 * n)
                        .map(|r| r.iter().skip(1).step_by(2).copied().collect())
                        .collect();
                    (r, i)
                } else if serial {
                    surface_origins::parallel::serial(cpu)
                } else {
                    cpu()
                };
                let t = start.elapsed().as_secs_f64() * 1e3;
                let data: Vec<f64> = re
                    .into_iter()
                    .flatten()
                    .zip(im.into_iter().flatten())
                    .flat_map(|(a, b)| [a, b])
                    .collect();
                assert_eq!(data.len(), oracle.len());
                let (e, i) = compare(&oracle, &data);
                worst[idx] = (e.max(worst[idx].0), i.max(worst[idx].1));
                assert!(e < 1e-10 && i < 1e-10, "{name}: {e} {i}");
                if k == 0 {
                    println!("{n} {name} first={t:.4}");
                } else {
                    times[idx].push(t);
                }
            }
        }
        for (idx, (name, _, _)) in backends.iter().enumerate() {
            times[idx].sort_by(f64::total_cmp);
            let (e, i) = worst[idx];
            println!(
                "{n} {name} median={:.4} min={:.4} field={e:e} intensity={i:e}",
                times[idx][4], times[idx][0]
            );
        }
    }
}
