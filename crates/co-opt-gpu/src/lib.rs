//! Optional FP64 stop aiming and FFT backends. The caller remains responsible for CPU fallback.
//! No driver is touched when the user has not selected a GPU backend.
use std::sync::{OnceLock, mpsc};
#[cfg(feature = "cubecl-cuda")]
mod aim;
#[cfg(feature = "cubecl-cuda")]
mod cube;
#[cfg(feature = "cuda")]
mod cufft;
#[cfg(feature = "cubecl-cuda")]
mod spot;
#[cfg(feature = "cubecl-cuda")]
mod wavefront;
#[cfg(feature = "cuda-oxide")]
pub mod oxide;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Engine {
    CuFft,
    CubeCl,
}
impl Engine {
    pub fn id(self) -> &'static str {
        match self {
            Self::CuFft => "cuda-cufft",
            Self::CubeCl => "cubecl-cuda",
        }
    }
    pub fn selected() -> Option<Self> {
        match std::env::var("COOPT_GPU").ok()?.trim() {
            "cufft" if cfg!(feature = "cuda") => Some(Self::CuFft),
            "cubecl" if cfg!(feature = "cubecl-cuda") => Some(Self::CubeCl),
            _ => None,
        }
    }
}

type Samples = Result<Vec<f64>, String>;
enum Job {
    #[cfg(feature = "cuda-oxide")]
    Oxide { kernel: oxide::Kernel, train: Vec<f64>, input: Vec<f64> },
    #[cfg(feature = "cubecl-cuda")]
    Wavefront { train:Vec<f64>, launch:Vec<f64> },
    #[cfg(feature = "cubecl-cuda")]
    Spots {
        train: Vec<f64>,
        offsets: Vec<f64>,
        faces: usize,
        stop: usize,
        columns: usize,
    },
    Fft {
        field: Vec<f64>,
        n: usize,
        engine: Engine,
    },
    #[cfg(feature = "cubecl-cuda")]
    Aim {
        train: Vec<f64>,
        input: Vec<f64>,
        estimate: bool,
    },
}
struct Task {
    job: Job,
    result: mpsc::SyncSender<Samples>,
}
fn compute(task: &Task) -> Samples {
    match &task.job {
        #[cfg(feature = "cuda-oxide")]
        Job::Oxide { kernel, train, input } => oxide::run(kernel, train, input),
        #[cfg(feature = "cubecl-cuda")]
        Job::Wavefront { train, launch } => wavefront::run(train,launch),
        #[cfg(feature = "cubecl-cuda")]
        Job::Spots {
            train,
            offsets,
            faces,
            stop,
            columns,
        } => spot::run(train, offsets, *faces, *stop, *columns),
        #[cfg(feature = "cuda")]
        Job::Fft {
            field,
            n,
            engine: Engine::CuFft,
        } => cufft::forward(field, *n),
        #[cfg(feature = "cubecl-cuda")]
        Job::Fft {
            field,
            n,
            engine: Engine::CubeCl,
        } => cube::forward(field, *n),
        #[cfg(feature = "cubecl-cuda")]
        Job::Aim {
            train,
            input,
            estimate,
        } => aim::project(train, input, *estimate),
        #[cfg(not(all(feature = "cuda", feature = "cubecl-cuda")))]
        _ => Err("GPU backend not built".into()),
    }
}

#[cfg(feature = "cubecl-cuda")]
fn client() -> Result<cubecl::client::Client, String> {
    // The worker owns one CUDA client. Device enumeration, context setup
    // and the shared-library probe must not run for every field or wavelength.
    thread_local! {
        static CLIENT:Result<cubecl::client::Client,String>={
            // SAFETY: ask the platform loader before opening CUDA device zero.
            if unsafe { cudarc::driver::sys::is_culib_present() } {
                cubecl::Device::cuda(0).map(|d|d.client())
                    .map_err(|e|format!("CUDA unavailable: {e:?}"))
            } else { Err("CUDA driver missing".into()) }
        };
    }
    CLIENT.with(Clone::clone)
}
fn worker() -> Result<mpsc::SyncSender<Task>, String> {
    let (tx, rx) = mpsc::sync_channel::<Task>(1);
    std::thread::Builder::new()
        .name("coopt-gpu".into())
        .spawn(move || {
            // One device context and at most one pinned cuFFT plan, even when many
            // PSF fields are scheduled on different Rayon workers.
            for job in rx {
                let result = compute(&job);
                let _ = job.result.send(result);
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(tx)
}
fn execute(job: Job) -> Samples {
    static WORKER: OnceLock<Result<mpsc::SyncSender<Task>, String>> = OnceLock::new();
    let tx = WORKER.get_or_init(worker).as_ref().map_err(Clone::clone)?;
    let (result, done) = mpsc::sync_channel(1);
    tx.send(Task { job, result })
        .map_err(|_| "GPU worker stopped")?;
    done.recv().map_err(|_| "GPU worker failed".to_string())?
}

/// Each face carries vertex z, radius (zero for a plane), clear radius
/// (zero for open), incident index and transmitted index. Each ray is xyz, lmn.
#[cfg(feature = "cubecl-cuda")]
pub fn trace_wavefront(train:Vec<f64>, launch:Vec<f64>) -> Samples {
    execute(Job::Wavefront { train, launch })
}

/// All fields, wavelengths and the requested first derivatives share one
/// device submission. The CPU owns unsupported rays and ordered reductions.
#[cfg(feature = "cubecl-cuda")]
pub fn trace_spot_bundle(
    train: Vec<f64>,
    offsets: Vec<f64>,
    faces: usize,
    stop: usize,
    columns: usize,
) -> Samples {
    spot::check(&train, &offsets, faces, stop, columns)?;
    execute(Job::Spots {
        train,
        offsets,
        faces,
        stop,
        columns,
    })
}

/// Rows are [vertex z, radius, curvature, index ratio, gap flag].
/// Samples are [launch xyz, target xy, unit direction xyz, tolerance].
/// Returns [launch x, launch y, converged] records in the input order.
#[cfg(feature = "cubecl-cuda")]
pub fn aim_pupil(train: &[f64], input: &[f64]) -> Samples {
    aim_job(train, input, false)
}

/// Surface solver only. These launch estimates require host verification
/// and are not valid ray intercepts or physical transmission decisions.
#[cfg(feature = "cubecl-cuda")]
pub fn predict_pupil(train: &[f64], input: &[f64]) -> Samples {
    aim_job(train, input, true)
}

#[cfg(feature = "cubecl-cuda")]
fn check_aim(train: &[f64], input: &[f64]) -> Result<(), String> {
    if train.len() % 5 != 0
        || !(1..=64).contains(&(train.len() / 5))
        || input.len() % 9 != 0
        || !(1..=524288).contains(&(input.len() / 9))
        || !train.iter().chain(input).all(|v| v.is_finite())
        || input.chunks_exact(9).any(|v| v[8] <= 0.)
    {
        return Err("Invalid pupil batch".into());
    }
    Ok(())
}

#[cfg(feature = "cubecl-cuda")]
fn aim_job(train: &[f64], input: &[f64], estimate: bool) -> Samples {
    check_aim(train, input)?;
    execute(Job::Aim {
        estimate,
        train: train.to_vec(),
        input: input.to_vec(),
    })
}

/// Input and output are row-major complex (re,im) FP64. No normalization.
pub fn forward(engine: Engine, field: Vec<f64>, n: usize) -> Samples {
    if !(2..=4096).contains(&n) || !n.is_power_of_two() || field.len() != 2 * n * n {
        return Err("Invalid square complex field".into());
    }
    let data = execute(Job::Fft { field, n, engine })?;
    if data.len() != 2 * n * n || !data.iter().all(|x| x.is_finite()) {
        return Err("Invalid FFT result".into());
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(feature = "cubecl-cuda")]
    #[test]
    fn invalid_pupils_do_not_touch_the_driver() {
        for input in [vec![], vec![0.; 8], vec![0.; 9], vec![f64::NAN; 9]] {
            assert!(aim_pupil(&[0.; 5], &input).is_err());
        }
        assert!(aim_pupil(&[0.; 6], &[1.; 9]).is_err());
    }

    #[cfg(feature = "cubecl-cuda")]
    #[test]
    #[ignore = "requires CUDA"]
    fn plane_stop_on_device_with_partial_last_block() {
        let starts = [0., 0., -1., 1.5, -0.5, 0., 0., 1., 1e-10].repeat(257);
        let results = aim_pupil(&[1., 0., 0., 1., 0.], &starts).unwrap();
        assert_eq!(results.len(), 257 * 3);
        for q in results.chunks_exact(3) {
            assert!(
                (q[0] - 1.5).abs() < 1e-10 && (q[1] + 0.5).abs() < 1e-10 && q[2] == 1.,
                "{q:?}"
            );
        }
    }

    #[test]
    fn bad_inputs_never_initialize_cuda() {
        for n in [0, 1, 2, 3, 512, 8192, usize::MAX] {
            for e in [Engine::CuFft, Engine::CubeCl] {
                assert!(forward(e, vec![], n).is_err());
            }
        }
    }
}
