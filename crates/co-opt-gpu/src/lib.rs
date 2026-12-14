//! Optional FP64 FFT backends. The caller remains responsible for CPU fallback.
//! No driver is touched when the user has not selected a GPU backend.
use std::sync::{OnceLock, mpsc};
#[cfg(feature = "cubecl-cuda")]
mod cube;
#[cfg(feature = "cuda")]
mod cufft;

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
struct Task {
    field: Vec<f64>,
    n: usize,
    engine: Engine,
    result: mpsc::SyncSender<Samples>,
}
fn compute(job: &Task) -> Samples {
    match job.engine {
        #[cfg(feature = "cuda")]
        Engine::CuFft => cufft::forward(&job.field, job.n),
        #[cfg(feature = "cubecl-cuda")]
        Engine::CubeCl => {
            // SAFETY: query the platform loader before opening CUDA device zero.
            if !unsafe { cudarc::driver::sys::is_culib_present() } {
                return Err("CUDA driver missing".into());
            }
            cube::forward(&job.field, job.n)
        }
        #[cfg(not(all(feature = "cuda", feature = "cubecl-cuda")))]
        _ => Err("GPU backend not built".into()),
    }
}
fn worker() -> Result<mpsc::SyncSender<Task>, String> {
    let (tx, rx) = mpsc::sync_channel::<Task>(1);
    std::thread::Builder::new()
        .name("coopt-fft".into())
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
/// Input and output are row-major complex (re,im) FP64. No normalization.
pub fn forward(engine: Engine, field: Vec<f64>, n: usize) -> Samples {
    if !(2..=4096).contains(&n) || !n.is_power_of_two() || field.len() != 2 * n * n {
        return Err("Invalid square complex field".into());
    }
    static WORKER: OnceLock<Result<mpsc::SyncSender<Task>, String>> = OnceLock::new();
    let tx = WORKER.get_or_init(worker).as_ref().map_err(Clone::clone)?;
    let (result, done) = mpsc::sync_channel(1);
    tx.send(Task {
        field,
        n,
        engine,
        result,
    })
    .map_err(|_| "GPU worker stopped")?;
    let data = done.recv().map_err(|_| "GPU worker failed")??;
    if data.len() != 2 * n * n || !data.iter().all(|x| x.is_finite()) {
        return Err("Invalid FFT result".into());
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bad_inputs_never_initialize_cuda() {
        for n in [0, 1, 2, 3, 512, 8192, usize::MAX] {
            for e in [Engine::CuFft, Engine::CubeCl] {
                assert!(forward(e, vec![], n).is_err());
            }
        }
    }
}
